import { users, workspaceMembers, workspaces } from '@mirro/db';
import {
  addMemberBodySchema,
  createWorkspaceBodySchema,
  memberSchema,
  updateMemberBodySchema,
  workspaceSchema,
} from '@mirro/shared';
import { and, asc, eq, isNotNull, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import { notifyAccessChanged, userByEmail, type RouteContext } from './context.js';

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
        response: { 201: memberSchema },
      },
    },
    async (request, reply) => {
      const { email, role } = request.body;
      const user = await userByEmail(db, email);
      const isOwner = user.userId === (await ownerOf(request.params.id));
      const added = isOwner
        ? []
        : await db
            .insert(workspaceMembers)
            .values({ workspaceId: request.params.id, userId: user.userId, role })
            .onConflictDoNothing()
            .returning();
      if (added.length === 0) throw new HttpError(409, 'Already a member');
      await notifyAccessChanged(sync, request, user.userId);
      return reply.code(201).send({ ...user, role });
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
