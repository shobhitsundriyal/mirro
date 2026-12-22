// Comment threads pinned to a board, with @mentions.
import { boards, comments, getBoardAccess, mentions, notifications, users } from '@mirro/db';
import {
  commentSchema,
  createCommentBodySchema,
  EXCERPT_MAX_LENGTH,
  updateCommentBodySchema,
  type NotificationPayload,
} from '@mirro/shared';
import { and, asc, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import { notifyCommentsChanged, type RouteContext } from './context.js';

const commentParamsSchema = z.object({ id: z.uuid(), commentId: z.uuid() });

function excerptOf(body: string): string {
  if (body.length <= EXCERPT_MAX_LENGTH) return body;
  // Never cut a surrogate pair in half.
  return `${body.slice(0, EXCERPT_MAX_LENGTH - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

export const commentRoutes: FastifyPluginAsyncZod<RouteContext> = async (
  app,
  { db, sync, auth },
) => {
  app.addHook('onRequest', auth.authenticate);

  /** Oldest first, in two queries however many comments there are. */
  async function readComments(where: SQL) {
    const [rows, mentioned] = await Promise.all([
      db
        .select({ comment: comments, authorName: users.name })
        .from(comments)
        .leftJoin(users, eq(users.id, comments.authorId))
        .where(where)
        .orderBy(asc(comments.createdAt), asc(comments.id)),
      db
        .select({ commentId: mentions.commentId, id: users.id, name: users.name })
        .from(mentions)
        .innerJoin(comments, eq(comments.id, mentions.commentId))
        .innerJoin(users, eq(users.id, mentions.userId))
        .where(where)
        .orderBy(asc(users.name)),
    ]);
    const byComment = new Map<string, { id: string; name: string }[]>();
    for (const { commentId, id, name } of mentioned) {
      const ofComment = byComment.get(commentId) ?? [];
      byComment.set(commentId, [...ofComment, { id, name }]);
    }
    return rows.map(({ comment, authorName }) => ({
      id: comment.id,
      boardId: comment.boardId,
      objectId: comment.objectId,
      x: comment.x,
      y: comment.y,
      parentId: comment.parentId,
      author: comment.authorId === null ? null : { id: comment.authorId, name: authorName! },
      isAi: comment.isAi,
      body: comment.body,
      resolved: comment.resolved,
      mentions: byComment.get(comment.id) ?? [],
      createdAt: comment.createdAt.toISOString(),
    }));
  }

  async function readComment(id: string) {
    const [comment] = await readComments(eq(comments.id, id));
    if (!comment) throw new HttpError(404, 'Comment not found');
    return comment;
  }

  /** A comment of another board is as good as missing. */
  async function findComment(boardId: string, commentId: string) {
    const [comment] = await db
      .select({ authorId: comments.authorId, parentId: comments.parentId })
      .from(comments)
      .where(and(eq(comments.id, commentId), eq(comments.boardId, boardId)));
    if (!comment) throw new HttpError(404, 'Comment not found');
    return comment;
  }

  /** Of the mentioned users, those who can open the board. At most 20 lookups. */
  async function withAccess(boardId: string, userIds: string[]): Promise<string[]> {
    const unique = [...new Set(userIds.map((id) => id.toLowerCase()))];
    const access = await Promise.all(unique.map((id) => getBoardAccess(db, id, boardId)));
    return unique.filter((_, i) => access[i]!.role !== null);
  }

  app.get(
    '/boards/:id/comments',
    {
      preHandler: auth.requireBoardRole('viewer'),
      schema: { params: idParamsSchema, response: { 200: z.array(commentSchema) } },
    },
    (request) => readComments(eq(comments.boardId, request.params.id)),
  );

  app.post(
    '/boards/:id/comments',
    {
      preHandler: auth.requireBoardRole('commenter'),
      schema: {
        params: idParamsSchema,
        body: createCommentBodySchema,
        response: { 201: commentSchema },
      },
    },
    async (request, reply) => {
      const boardId = request.params.id;
      const { userId, body: input } = request;
      const mentioned = await withAccess(boardId, input.mentions ?? []);
      // The row is kept for a self-mention, but nobody is notified about their own comment.
      const notified = mentioned.filter((id) => id !== userId);
      const pin =
        'parentId' in input
          ? { parentId: input.parentId }
          : { x: input.x, y: input.y, objectId: input.objectId ?? null };

      const commentId = await db.transaction(async (tx) => {
        if ('parentId' in input) {
          // Locked, so that the thread cannot be deleted before the reply is in.
          const [root] = await tx
            .select({ id: comments.id })
            .from(comments)
            .where(
              and(
                eq(comments.id, input.parentId),
                eq(comments.boardId, boardId),
                isNull(comments.parentId),
              ),
            )
            .for('key share');
          if (!root) throw new HttpError(404, 'Thread not found');
        }
        const [created] = await tx
          .insert(comments)
          .values({ boardId, authorId: userId, body: input.body, ...pin })
          .returning({ id: comments.id });
        const { id } = created!;
        if (mentioned.length > 0) {
          await tx
            .insert(mentions)
            .values(mentioned.map((user) => ({ commentId: id, userId: user })));
        }
        if (notified.length > 0) {
          const [context] = await tx
            .select({ boardTitle: boards.title, authorName: users.name })
            .from(boards)
            .innerJoin(users, eq(users.id, userId))
            .where(eq(boards.id, boardId));
          const payload: NotificationPayload = {
            ...context!,
            boardId: boardId.toLowerCase(),
            commentId: id,
            threadId: 'parentId' in input ? input.parentId.toLowerCase() : id,
            excerpt: excerptOf(input.body),
          };
          await tx
            .insert(notifications)
            .values(notified.map((user) => ({ userId: user, kind: 'mention', payload })));
        }
        return id;
      });

      await notifyCommentsChanged(sync, request, boardId, notified);
      return reply.code(201).send(await readComment(commentId));
    },
  );

  app.patch(
    '/boards/:id/comments/:commentId',
    {
      preHandler: auth.requireBoardRole('commenter'),
      schema: {
        params: commentParamsSchema,
        body: updateCommentBodySchema,
        response: { 200: commentSchema },
      },
    },
    async (request) => {
      const { id: boardId, commentId } = request.params;
      const { parentId } = await findComment(boardId, commentId);
      if (parentId !== null) throw new HttpError(400, 'Only a thread can be resolved');
      await db
        .update(comments)
        .set({ resolved: request.body.resolved })
        .where(eq(comments.id, commentId));
      await notifyCommentsChanged(sync, request, boardId, []);
      return readComment(commentId);
    },
  );

  app.delete(
    '/boards/:id/comments/:commentId',
    {
      preHandler: auth.requireBoardRole('commenter'),
      schema: { params: commentParamsSchema, response: { 204: z.void() } },
    },
    async (request, reply) => {
      const { id: boardId, commentId } = request.params;
      const { authorId } = await findComment(boardId, commentId);
      if (authorId !== request.userId && request.role !== 'owner') {
        throw new HttpError(403, 'You do not have permission to do this');
      }
      const removed = await db.transaction(async (tx) => {
        // First, so that it waits for a reply being written, whose notifications then go too.
        await tx.delete(comments).where(eq(comments.id, commentId));
        const id = commentId.toLowerCase();
        return tx
          .delete(notifications)
          .where(
            or(
              sql`${notifications.payload}->>'commentId' = ${id}`,
              sql`${notifications.payload}->>'threadId' = ${id}`,
            ),
          )
          .returning({ userId: notifications.userId });
      });
      const affected = [...new Set(removed.map((row) => row.userId))].slice(0, 1000);
      await notifyCommentsChanged(sync, request, boardId, affected);
      return reply.code(204).send();
    },
  );
};
