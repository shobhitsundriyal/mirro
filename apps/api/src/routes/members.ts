import {
  boardMembers,
  boards,
  effectiveBoardRole,
  getBoardAccess,
  getWorkspaceRole,
  users,
  workspaceMembers,
  workspaces,
} from '@mirro/db';
import {
  addMemberBodySchema,
  hasRole,
  inviteSchema,
  memberSchema,
  updateMemberBodySchema,
  type Member,
} from '@mirro/shared';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import { notifyAccessChanged, userByEmail, type RouteContext } from './context.js';
import { storeInvite } from './invites.js';
import { lockEmail, takeSeat } from './seats.js';

const memberParamsSchema = z.object({ id: z.uuid(), userId: z.uuid() });

export const memberRoutes: FastifyPluginAsyncZod<RouteContext> = async (
  app,
  { db, sync, auth },
) => {
  app.addHook('onRequest', auth.authenticate);

  const workspaceOf = async (boardId: string, conn: Pick<typeof db, 'select'> = db) => {
    const [row] = await conn
      .select({ id: workspaces.id, ownerId: workspaces.ownerId })
      .from(boards)
      .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
      .where(eq(boards.id, boardId));
    if (!row) throw new HttpError(404, 'Board not found');
    return row;
  };

  // Workspace owners (the creator and 'owner' members) own every board, whatever a row says.
  const assertNotWorkspaceOwner = async (
    boardId: string,
    userId: string,
    conn: Pick<typeof db, 'select'> = db,
  ) => {
    const { id } = await workspaceOf(boardId, conn);
    const { role } = await getWorkspaceRole(conn, userId, id);
    if (role === 'owner') {
      throw new HttpError(409, "A workspace owner's access cannot be changed");
    }
    return role;
  };

  app.get(
    '/boards/:id/members',
    {
      preHandler: auth.requireBoardRole('viewer'),
      schema: { params: idParamsSchema, response: { 200: z.array(memberSchema) } },
    },
    async (request) => {
      const boardId = request.params.id;
      const workspace = await workspaceOf(boardId);
      const rows = await db
        .select({
          userId: users.id,
          email: users.email,
          name: users.name,
          workspaceRole: workspaceMembers.role,
          boardRole: boardMembers.role,
        })
        .from(users)
        .leftJoin(
          workspaceMembers,
          and(
            eq(workspaceMembers.userId, users.id),
            eq(workspaceMembers.workspaceId, workspace.id),
          ),
        )
        .leftJoin(
          boardMembers,
          and(eq(boardMembers.userId, users.id), eq(boardMembers.boardId, boardId)),
        )
        .where(
          or(
            eq(users.id, workspace.ownerId),
            inArray(
              users.id,
              db
                .select({ id: workspaceMembers.userId })
                .from(workspaceMembers)
                .where(eq(workspaceMembers.workspaceId, workspace.id)),
            ),
            inArray(
              users.id,
              db
                .select({ id: boardMembers.userId })
                .from(boardMembers)
                .where(eq(boardMembers.boardId, boardId)),
            ),
          ),
        )
        .orderBy(asc(users.name));
      return rows.map(({ userId, email, name, workspaceRole, boardRole }) => ({
        userId,
        email,
        name,
        role: effectiveBoardRole({
          isWorkspaceOwner: userId === workspace.ownerId,
          workspaceRole,
          boardRole,
        })!,
      }));
    },
  );

  app.post(
    '/boards/:id/members',
    {
      preHandler: auth.requireBoardRole('owner'),
      schema: {
        params: idParamsSchema,
        body: addMemberBodySchema,
        response: { 201: memberSchema, 202: inviteSchema },
      },
    },
    async (request, reply) => {
      const { email, role } = request.body;
      const boardId = request.params.id;
      // Only tx in here: asking for a second connection while holding a lock can starve the pool.
      const result = await db.transaction(async (tx) => {
        await lockEmail(tx, email);
        const user = await userByEmail(tx, email);
        const { id: workspaceId } = await workspaceOf(boardId, tx);
        if (!user) {
          return { invite: await storeInvite(tx, { workspaceId, boardId, email, role }) };
        }
        await assertNotWorkspaceOwner(boardId, user.userId, tx);
        await takeSeat(tx, workspaceId, { userId: user.userId });
        const added = await tx
          .insert(boardMembers)
          .values({ boardId, userId: user.userId, role })
          .onConflictDoNothing()
          .returning();
        if (added.length === 0) throw new HttpError(409, 'Already a member');
        return { member: { ...user, role } satisfies Member };
      });
      if (!result.member) return reply.code(202).send(result.invite);
      await notifyAccessChanged(sync, request, result.member.userId);
      return reply.code(201).send(result.member);
    },
  );

  app.patch(
    '/boards/:id/members/:userId',
    {
      preHandler: auth.requireBoardRole('owner'),
      schema: {
        params: memberParamsSchema,
        body: updateMemberBodySchema,
        response: { 200: memberSchema },
      },
    },
    async (request) => {
      const { id: boardId, userId } = request.params;
      const { role } = request.body;
      await assertNotWorkspaceOwner(boardId, userId);
      // Someone with access only through the workspace gets an explicit board role here.
      if (!(await getBoardAccess(db, userId, boardId)).role) {
        throw new HttpError(404, 'Member not found');
      }
      await db
        .insert(boardMembers)
        .values({ boardId, userId, role })
        .onConflictDoUpdate({
          target: [boardMembers.boardId, boardMembers.userId],
          set: { role },
        });
      await notifyAccessChanged(sync, request, userId);
      const [user] = await db
        .select({ email: users.email, name: users.name })
        .from(users)
        .where(eq(users.id, userId));
      return { userId, role, ...user! };
    },
  );

  app.delete(
    '/boards/:id/members/:userId',
    {
      preHandler: auth.requireBoardRole('viewer'),
      schema: { params: memberParamsSchema, response: { 204: z.void() } },
    },
    async (request, reply) => {
      const { id: boardId, userId } = request.params;
      if (userId !== request.userId && request.role !== 'owner') {
        throw new HttpError(403, 'You do not have permission to do this');
      }
      const workspaceRole = await assertNotWorkspaceOwner(boardId, userId);
      // Without the board row the workspace role applies again. An owner may restore that,
      // but nobody may lift their own restriction by leaving the board.
      if (request.role !== 'owner' && workspaceRole && !hasRole(request.role, workspaceRole)) {
        throw new HttpError(403, 'You do not have permission to do this');
      }
      const removed = await db
        .delete(boardMembers)
        .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, userId)))
        .returning();
      if (removed.length === 0) throw new HttpError(404, 'Member not found');
      await notifyAccessChanged(sync, request, userId);
      return reply.code(204).send();
    },
  );
};
