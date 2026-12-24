import { randomUUID } from 'node:crypto';
import { boardMembers, boards, users, workspaceMembers, workspaces } from '@mirro/db';
import {
  createObjectInputSchema,
  evalSessionSchema,
  objectsResponseSchema,
  ROLES,
  updateObjectInputSchema,
  type BoardOp,
  type Role,
} from '@mirro/shared';
import { signToken } from '@mirro/shared/token';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import { SyncError } from '@mirro/shared/sync-client';
import type { RouteContext } from './context.js';

/** Not an argon2 hash, so no password can ever match it. */
const NO_PASSWORD = '!';
const SESSION_RATE_LIMIT_MAX = 120;

// Object ids are Yjs map keys, not uuids.
const objectParamsSchema = z.object({ id: z.uuid(), objectId: z.string().min(1).max(128) });
const objectIdSchema = z.object({ id: z.string() });

/** Test hooks for the graders (PLAN.md section 10). Registered only when EVAL_HOOKS=1. */
export const evalRoutes: FastifyPluginAsyncZod<RouteContext> = async (
  app,
  { db, sync, jwtSecret, auth },
) => {
  app.register(async (scope) => {
    // Takes no input: whatever body and content type the caller sends is ignored.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'string' }, (_request, _body, done) => done(null));

    // Each call creates users and a board. The other eval routes stay unlimited because
    // graders send object requests in parallel.
    const options = {
      config: { rateLimit: { max: SESSION_RATE_LIMIT_MAX, timeWindow: '1 minute' } },
      schema: { response: { 201: evalSessionSchema } },
    };
    scope.withTypeProvider<ZodTypeProvider>().post('/eval/session', options, async (_, reply) => {
      const session = await db.transaction(async (tx) => {
        const ids = {} as Record<Role, string>;
        for (const role of ROLES) {
          const [user] = await tx
            .insert(users)
            .values({
              email: `eval-${randomUUID()}-${role}@example.com`,
              name: `Eval ${role}`,
              passwordHash: NO_PASSWORD,
            })
            .returning({ id: users.id });
          ids[role] = user!.id;
        }
        const [workspace] = await tx
          .insert(workspaces)
          .values({ name: 'Eval workspace', ownerId: ids.owner })
          .returning({ id: workspaces.id });
        await tx
          .insert(workspaceMembers)
          .values({ workspaceId: workspace!.id, userId: ids.owner, role: 'owner' });
        const [board] = await tx
          .insert(boards)
          .values({ workspaceId: workspace!.id, title: 'Eval board', createdBy: ids.owner })
          .returning({ id: boards.id });
        await tx
          .insert(boardMembers)
          .values(ROLES.map((role) => ({ boardId: board!.id, userId: ids[role], role })));
        return { boardId: board!.id, ids };
      });

      const token = (role: Role) => signToken(session.ids[role], jwtSecret);
      return reply.code(201).send({
        board_id: session.boardId,
        owner_token: await token('owner'),
        editor_token: await token('editor'),
        commenter_token: await token('commenter'),
        viewer_token: await token('viewer'),
      });
    });
  });

  // Board writes never touch Postgres: they go into the live Y.Doc through sync.
  const applyOne = async (boardId: string, userId: string, op: BoardOp) => {
    const { results } = await sync.apply(boardId, { ops: [op], origin: `rest:${userId}` });
    const [result] = results;
    if (!result) throw new SyncError(502, 'Sync returned no result');
    return result;
  };

  const applyExisting = async (boardId: string, userId: string, op: BoardOp) => {
    const result = await applyOne(boardId, userId, op);
    if (!result.applied) throw new HttpError(404, 'Object not found');
    return result;
  };

  app.get(
    '/boards/:id/objects',
    {
      onRequest: auth.authenticate,
      preHandler: auth.requireBoardRole('viewer'),
      schema: { params: idParamsSchema, response: { 200: objectsResponseSchema } },
    },
    async (request) => ({ objects: await sync.listObjects(request.params.id) }),
  );

  app.post(
    '/boards/:id/objects',
    {
      onRequest: auth.authenticate,
      preHandler: auth.requireBoardRole('editor'),
      schema: {
        params: idParamsSchema,
        body: createObjectInputSchema,
        response: { 201: objectIdSchema },
      },
    },
    async (request, reply) => {
      const { id, applied } = await applyOne(request.params.id, request.userId, {
        op: 'create',
        object: request.body,
        createdBy: request.userId,
      });
      if (!applied) throw new SyncError(502, 'Sync did not create the object');
      return reply.code(201).send({ id });
    },
  );

  app.patch(
    '/boards/:id/objects/:objectId',
    {
      onRequest: auth.authenticate,
      preHandler: auth.requireBoardRole('editor'),
      schema: {
        params: objectParamsSchema,
        body: updateObjectInputSchema,
        response: { 200: objectIdSchema },
      },
    },
    async (request) => {
      const { id, objectId } = request.params;
      await applyExisting(id, request.userId, { op: 'update', id: objectId, patch: request.body });
      return { id: objectId };
    },
  );

  app.delete(
    '/boards/:id/objects/:objectId',
    {
      onRequest: auth.authenticate,
      preHandler: auth.requireBoardRole('editor'),
      schema: { params: objectParamsSchema, response: { 204: z.void() } },
    },
    async (request, reply) => {
      const { id, objectId } = request.params;
      await applyExisting(id, request.userId, { op: 'delete', id: objectId });
      return reply.code(204).send();
    },
  );
};
