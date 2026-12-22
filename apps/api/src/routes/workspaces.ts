import { users, workspaceMembers, workspaces } from '@mirro/db';
import {
  addMemberBodySchema,
  createWorkspaceBodySchema,
  inviteSchema,
  MAX_EXTRA_WORKSPACES,
  memberSchema,
  updateMemberBodySchema,
  workspaceSchema,
  type Member,
} from '@mirro/shared';
import { and, asc, eq, isNotNull, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import { notifyAccessChanged, userByEmail, type RouteContext } from './context.js';
import { storeInvite } from './invites.js';
import { lockEmail, takeSeat } from './seats.js';

const memberParamsSchema = z.object({ id: z.uuid(), userId: z.uuid() });

export const workspaceRoutes: FastifyPluginAsyncZod<RouteContext> = async (
  app,
  { db, sync, auth },
) => {
  app.addHook('onRequest', auth.authenticate);

  const ownerOf = async (workspaceId: string) => {
    const [row] = await db
      .select({ ownerId: workspaces.ownerId })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    return row?.ownerId;
  };

  const membership = (workspaceId: string, userId: string) =>
    and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId));

  app.get(
    '/workspaces',
    { schema: { response: { 200: z.array(workspaceSchema) } } },
    async (request) => {
      const rows = await db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          ownerId: workspaces.ownerId,
          role: workspaceMembers.role,
        })
        .from(workspaces)
        .leftJoin(
          workspaceMembers,
          and(
            eq(workspaceMembers.workspaceId, workspaces.id),
            eq(workspaceMembers.userId, request.userId),
          ),
        )
        .where(or(eq(workspaces.ownerId, request.userId), isNotNull(workspaceMembers.userId)))
        .orderBy(asc(workspaces.createdAt), asc(workspaces.id));
      // Only a workspace the caller owns can be the default. Invites never are.
      const defaultId = rows.find((row) => row.ownerId === request.userId)?.id;
      const list = rows.map(({ id, name, ownerId, role }) => ({
        id,
        name,
        role: ownerId === request.userId ? ('owner' as const) : role!,
        isDefault: id === defaultId,
      }));
      return [...list.filter((w) => w.isDefault), ...list.filter((w) => !w.isDefault)];
    },
  );

  app.post(
    '/workspaces',
    { schema: { body: createWorkspaceBodySchema, response: { 201: workspaceSchema } } },
    async (request, reply) => {
      const { name } = request.body;
      const id = await db.transaction(async (tx) => {
        // Locked so that two parallel requests cannot both take the last place.
        const [caller] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, request.userId))
          .for('no key update');
        if (!caller) throw new HttpError(401, 'Authentication required');
        // Owned, not the member role: being made an owner of someone else's does not count.
        const owned = await tx.$count(workspaces, eq(workspaces.ownerId, request.userId));
        // The extra one is the default workspace.
        if (owned >= 1 + MAX_EXTRA_WORKSPACES) {
          throw new HttpError(
            409,
            `You can create at most ${MAX_EXTRA_WORKSPACES} workspaces besides your default one`,
          );
        }
        const [workspace] = await tx
          .insert(workspaces)
          .values({ name, ownerId: request.userId })
          .returning({ id: workspaces.id });
        await tx
          .insert(workspaceMembers)
          .values({ workspaceId: workspace!.id, userId: request.userId, role: 'owner' });
        return workspace!.id;
      });
      // Signup already made the default workspace, so a new one never is.
      return reply.code(201).send({ id, name, role: 'owner', isDefault: false });
    },
  );

  app.get(
    '/workspaces/:id/members',
    {
      preHandler: auth.requireWorkspaceRole('viewer'),
      schema: { params: idParamsSchema, response: { 200: z.array(memberSchema) } },
    },
    async (request) => {
      const ownerId = await ownerOf(request.params.id);
      const rows = await db
        .select({
          userId: users.id,
          email: users.email,
          name: users.name,
          role: workspaceMembers.role,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(eq(workspaceMembers.workspaceId, request.params.id))
        .orderBy(asc(users.name));
      return rows.map((row) => (row.userId === ownerId ? { ...row, role: 'owner' as const } : row));
    },
  );

  app.post(
    '/workspaces/:id/members',
    {
      preHandler: auth.requireWorkspaceRole('owner'),
      schema: {
        params: idParamsSchema,
        body: addMemberBodySchema,
        response: { 201: memberSchema, 202: inviteSchema },
      },
    },
    async (request, reply) => {
      const { email, role } = request.body;
      const workspaceId = request.params.id;
      const result = await db.transaction(async (tx) => {
        await lockEmail(tx, email);
        const user = await userByEmail(tx, email);
        if (!user) {
          return { invite: await storeInvite(tx, { workspaceId, boardId: null, email, role }) };
        }
        // takeSeat locks the workspace, and lets its creator through without a place.
        await takeSeat(tx, workspaceId, { userId: user.userId });
        const [workspace] = await tx
          .select({ ownerId: workspaces.ownerId })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId));
        const added =
          user.userId === workspace?.ownerId
            ? []
            : await tx
                .insert(workspaceMembers)
                .values({ workspaceId, userId: user.userId, role })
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
    '/workspaces/:id/members/:userId',
    {
      preHandler: auth.requireWorkspaceRole('owner'),
      schema: {
        params: memberParamsSchema,
        body: updateMemberBodySchema,
        response: { 200: memberSchema },
      },
    },
    async (request) => {
      const { id, userId } = request.params;
      const { role } = request.body;
      if (userId === (await ownerOf(id))) {
        throw new HttpError(409, "The workspace owner's role cannot be changed");
      }
      const updated = await db
        .update(workspaceMembers)
        .set({ role })
        .where(membership(id, userId))
        .returning();
      if (updated.length === 0) throw new HttpError(404, 'Member not found');
      await notifyAccessChanged(sync, request, userId);
      const [user] = await db
        .select({ email: users.email, name: users.name })
        .from(users)
        .where(eq(users.id, userId));
      return { userId, role, ...user! };
    },
  );

  app.delete(
    '/workspaces/:id/members/:userId',
    {
      preHandler: auth.requireWorkspaceRole('viewer'),
      schema: { params: memberParamsSchema, response: { 204: z.void() } },
    },
    async (request, reply) => {
      const { id, userId } = request.params;
      if (userId !== request.userId && request.role !== 'owner') {
        throw new HttpError(403, 'You do not have permission to do this');
      }
      if (userId === (await ownerOf(id))) {
        throw new HttpError(409, 'The workspace owner cannot be removed');
      }
      const removed = await db.delete(workspaceMembers).where(membership(id, userId)).returning();
      if (removed.length === 0) throw new HttpError(404, 'Member not found');
      await notifyAccessChanged(sync, request, userId);
      return reply.code(204).send();
    },
  );
};
