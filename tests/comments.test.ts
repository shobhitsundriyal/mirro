// Comments, mentions and notifications through the real API, sync and Postgres.
import { randomUUID } from 'node:crypto';
import { mentions, notifications } from '@mirro/db';
import { commentSchema, notificationsResponseSchema, type Comment } from '@mirro/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { startStack, type Stack, type TestUser } from './helpers/stack';
import { waitFor } from './helpers/wait';
import { sticky, type WsClient } from './helpers/ws';

type Team = Awaited<ReturnType<Stack['createTeam']>>;

let stack: Stack;
beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => {
  await stack?.stop();
});

const pin = { x: 5, y: -7.5 };

const post = (boardId: string, user: TestUser, body: object) =>
  stack.ok(commentSchema, 'POST', `/boards/${boardId}/comments`, { token: user.token, body });
const list = (boardId: string, user: TestUser) =>
  stack.ok(z.array(commentSchema), 'GET', `/boards/${boardId}/comments`, { token: user.token });
const inbox = (user: TestUser) =>
  stack.ok(notificationsResponseSchema, 'GET', '/notifications', { token: user.token });
const status = async (method: string, path: string, user?: TestUser, body?: unknown) =>
  (await stack.request(method, path, { token: user?.token, body })).status;
const path = (comment: Comment) => `/boards/${comment.boardId}/comments/${comment.id}`;
const markRead = (user: TestUser, body: object) =>
  status('POST', '/notifications/read', user, body);
const typesOf = (client: WsClient) => client.messages.map((message) => message.type).sort();

describe('roles', () => {
  let team: Team;
  let thread: Comment;
  beforeAll(async () => {
    team = await stack.createTeam();
    thread = await post(team.boardId, team.owner, { ...pin, body: 'first' });
  });

  it('lets a viewer read, and nothing else', async () => {
    const comments = `/boards/${team.boardId}/comments`;
    expect(await list(team.boardId, team.viewer)).toEqual([thread]);
    expect(await status('POST', comments, team.viewer, { ...pin, body: 'no' })).toBe(403);
    expect(await status('PATCH', path(thread), team.viewer, { resolved: true })).toBe(403);
    expect(await status('DELETE', path(thread), team.viewer)).toBe(403);
  });

  it('refuses an outsider with 403 and no token with 401', async () => {
    const comments = `/boards/${team.boardId}/comments`;
    for (const [user, expected] of [
      [team.outsider, 403],
      [undefined, 401],
    ] as const) {
      expect(await status('GET', comments, user)).toBe(expected);
      expect(await status('POST', comments, user, { ...pin, body: 'no' })).toBe(expected);
      expect(await status('PATCH', path(thread), user, { resolved: true })).toBe(expected);
      expect(await status('DELETE', path(thread), user)).toBe(expected);
    }
  });

  it('lets a commenter comment but still not edit the board', async () => {
    const comment = await post(team.boardId, team.commenter, { ...pin, body: 'may I' });
    expect(comment.author).toEqual({ id: team.commenter.id, name: 'Commenter' });
    const objects = `/boards/${team.boardId}/objects`;
    expect(await status('POST', objects, team.commenter, sticky('no'))).toBe(403);

    const commenter = await stack.connect(team.boardId, team.commenter.token);
    const owner = await stack.connect(team.boardId, team.owner.token);
    commenter.create(sticky('no'));
    const mark = randomUUID();
    commenter.provider.setAwarenessField('cursor', mark);
    await waitFor(
      () => [...owner.provider.awareness!.getStates().values()].some((s) => s.cursor === mark),
      'the awareness state',
    );
    expect(await stack.objects(team.boardId, team.owner.token)).toEqual([]);
    commenter.destroy();
    owner.destroy();
  });
});

describe('threads', () => {
  let team: Team;
  beforeAll(async () => {
    team = await stack.createTeam();
  });

  it('holds replies under a root, oldest first, and can be resolved', async () => {
    const root = await post(team.boardId, team.owner, {
      ...pin,
      objectId: 'obj-1',
      body: '  Root  ',
    });
    expect(root).toMatchObject({ ...pin, objectId: 'obj-1', parentId: null, body: 'Root' });
    const reply = await post(team.boardId, team.editor, { parentId: root.id, body: 'Reply' });
    expect(reply).toMatchObject({ parentId: root.id, x: null, y: null, objectId: null });

    const resolved = await stack.ok(commentSchema, 'PATCH', path(root), {
      token: team.commenter.token,
      body: { resolved: true },
    });
    expect(resolved).toEqual({ ...root, resolved: true });
    expect(await list(team.boardId, team.viewer)).toEqual([resolved, reply]);
    expect(await status('PATCH', path(reply), team.owner, { resolved: true })).toBe(400);
  });

  it('refuses a reply to a reply or to another board’s comment', async () => {
    const root = await post(team.boardId, team.owner, { ...pin, body: 'root' });
    const reply = await post(team.boardId, team.owner, { parentId: root.id, body: 'reply' });
    const other = await stack.createBoard(team.owner);
    const elsewhere = await post(other, team.owner, { ...pin, body: 'elsewhere' });

    const comments = `/boards/${team.boardId}/comments`;
    for (const parentId of [reply.id, elsewhere.id, randomUUID()]) {
      expect(await status('POST', comments, team.owner, { parentId, body: 'x' })).toBe(404);
    }
    const foreign = `${comments}/${elsewhere.id}`;
    expect(await status('PATCH', foreign, team.owner, { resolved: true })).toBe(404);
    expect(await status('DELETE', foreign, team.owner)).toBe(404);
  });

  it.each([
    ['no pin and no parent', { body: 'x' }],
    ['half a pin', { body: 'x', x: 1 }],
    ['a pinned reply', { body: 'x', parentId: randomUUID(), ...pin }],
    ['a blank body', { ...pin, body: '   ' }],
    ['a long body', { ...pin, body: 'x'.repeat(2001) }],
    ['too many mentions', { ...pin, body: 'x', mentions: Array(21).fill(randomUUID()) }],
  ])('rejects %s', async (_, body) => {
    expect(await status('POST', `/boards/${team.boardId}/comments`, team.owner, body)).toBe(400);
  });
});

describe('mentions and notifications', () => {
  let team: Team;
  beforeAll(async () => {
    team = await stack.createTeam();
  });

  it('notifies each mentioned member once, and neither outsiders nor the author', async () => {
    const { owner, editor, viewer, outsider, boardId } = team;
    const body = `Look ${'x'.repeat(200)}`;
    const comment = await post(boardId, owner, {
      ...pin,
      body,
      mentions: [editor.id, editor.id.toUpperCase(), owner.id, outsider.id, randomUUID()],
    });

    expect(comment.mentions.map((user) => user.id).sort()).toEqual([editor.id, owner.id].sort());
    const rows = await stack.db.select().from(mentions).where(eq(mentions.commentId, comment.id));
    expect(rows).toHaveLength(2);
    const { notifications: received, unread } = await inbox(editor);
    expect(unread).toBe(1);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      kind: 'mention',
      readAt: null,
      payload: {
        boardId,
        boardTitle: 'Integration board',
        commentId: comment.id,
        threadId: comment.id,
        authorName: 'Owner',
      },
    });
    expect(received[0]!.payload.excerpt).toHaveLength(140);
    for (const user of [owner, outsider, viewer]) {
      expect(await inbox(user)).toEqual({ notifications: [], unread: 0 });
    }
  });

  it('marks only the caller’s own as read, by id or all at once', async () => {
    const { owner, commenter, viewer, boardId } = team;
    for (const body of ['one', 'two', 'three']) {
      await post(boardId, owner, { ...pin, body, mentions: [commenter.id, viewer.id] });
    }
    const [newest] = (await inbox(commenter)).notifications;
    expect(newest!.payload.excerpt).toBe('three');

    expect(await markRead(viewer, { ids: [newest!.id] })).toBe(204);
    expect((await inbox(commenter)).unread).toBe(3);
    expect(await markRead(commenter, { ids: [newest!.id] })).toBe(204);
    expect((await inbox(commenter)).unread).toBe(2);
    expect(await markRead(commenter, {})).toBe(204);
    const read = await inbox(commenter);
    expect(read.unread).toBe(0);
    expect(read.notifications.every((n) => n.readAt !== null)).toBe(true);
    expect((await inbox(viewer)).unread).toBe(3);
    expect(await markRead(viewer, { ids: [] })).toBe(400);
    expect(await status('POST', '/notifications/read', undefined, {})).toBe(401);
  });

  it('hides them once access is removed, and skips a broken row', async () => {
    const { owner, boardId } = team;
    const guest = await stack.createUser('Guest');
    await stack.addMember(owner, boardId, guest, 'viewer');
    await post(boardId, owner, { ...pin, body: 'secret', mentions: [guest.id] });
    await stack.db
      .insert(notifications)
      .values({ userId: guest.id, kind: 'mention', payload: { boardId } });
    const visible = await inbox(guest);
    expect(visible.notifications).toHaveLength(1);
    expect(visible.unread).toBe(1);

    expect(await status('DELETE', `/boards/${boardId}/members/${guest.id}`, owner)).toBe(204);

    expect(await inbox(guest)).toEqual({ notifications: [], unread: 0 });
  });

  it('signals both over the socket, on the board and on another one', async () => {
    const { owner, editor, viewer, boardId } = team;
    const elsewhere = await stack.createBoard(editor);
    const onBoard = await stack.connect(boardId, viewer.token);
    const away = await stack.connect(elsewhere, editor.token);

    const comment = await post(boardId, owner, { ...pin, body: 'ping', mentions: [editor.id] });
    await waitFor(() => onBoard.messages.length > 0 && away.messages.length > 0, 'the messages');
    expect(typesOf(onBoard)).toEqual(['comments']);
    expect(typesOf(away)).toEqual(['notification']);

    await stack.ok(commentSchema, 'PATCH', path(comment), {
      token: owner.token,
      body: { resolved: true },
    });
    await waitFor(() => onBoard.messages.length === 2, 'the resolve message');
    expect(await status('DELETE', path(comment), owner)).toBe(204);
    // The mentioned user's notification went with the comment, so they hear of that too.
    await waitFor(() => onBoard.messages.length === 3 && away.messages.length === 2, 'the delete');
    expect(typesOf(away)).toEqual(['notification', 'notification']);
    onBoard.destroy();
    away.destroy();
  });
});

describe('deleting', () => {
  let team: Team;
  beforeAll(async () => {
    team = await stack.createTeam();
  });

  it('is for the author, while they may still comment, and for owners', async () => {
    const { owner, editor, commenter, boardId } = team;
    const mine = await post(boardId, commenter, { ...pin, body: 'mine' });
    const theirs = await post(boardId, owner, { ...pin, body: 'theirs' });

    expect(await status('DELETE', path(theirs), editor)).toBe(403);
    expect(await status('DELETE', path(mine), editor)).toBe(403);
    await stack.ok(z.unknown(), 'PATCH', `/boards/${boardId}/members/${commenter.id}`, {
      token: owner.token,
      body: { role: 'viewer' },
    });
    expect(await status('DELETE', path(mine), commenter)).toBe(403);
    expect(await status('DELETE', path(mine), owner)).toBe(204);
    expect(await status('DELETE', path(mine), owner)).toBe(404);
    expect(await status('DELETE', path(theirs), owner)).toBe(204);
    expect(await list(boardId, owner)).toEqual([]);
  });

  it('takes the replies and their notifications with it', async () => {
    const { owner, editor, boardId } = team;
    const root = await post(boardId, owner, { ...pin, body: 'root', mentions: [editor.id] });
    const first = await post(boardId, owner, {
      parentId: root.id,
      body: 'first',
      mentions: [editor.id],
    });
    await post(boardId, owner, { parentId: root.id, body: 'second', mentions: [editor.id] });
    expect((await inbox(editor)).unread).toBe(3);

    expect(await status('DELETE', path(first), owner)).toBe(204);
    expect((await inbox(editor)).unread).toBe(2);
    expect(await status('DELETE', path(root), owner)).toBe(204);
    expect(await inbox(editor)).toEqual({ notifications: [], unread: 0 });
    expect(await list(boardId, owner)).toEqual([]);
  });
});
