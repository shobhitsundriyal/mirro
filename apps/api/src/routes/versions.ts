// Version history. There is no restore route: a browser applies a version's objects to its own
// Y.Doc (restoreObjects), so that sync enforces its role and everyone sees it live.
import { boardVersions, users } from '@mirro/db';
import {
  createVersionBodySchema,
  decodeBoardState,
  objectsResponseSchema,
  versionSchema,
} from '@mirro/shared';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import type { RouteContext } from './context.js';

const LIST_LIMIT = 200;
const versionParamsSchema = z.object({ id: z.uuid(), versionId: z.uuid() });

export const versionRoutes: FastifyPluginAsyncZod<RouteContext> = async (
  app,
  { db, sync, auth },
) => {
  app.addHook('onRequest', auth.authenticate);

  // Editors only: an older version can hold deleted content that a viewer never saw.
  const editor = auth.requireBoardRole('editor');

  /** Newest first, without the state blobs. */
  async function listVersions(where: SQL | undefined) {
    const rows = await db
      .select({
        id: boardVersions.id,
        label: boardVersions.label,
        createdAt: boardVersions.createdAt,
        authorId: users.id,
        authorName: users.name,
      })
      .from(boardVersions)
      .leftJoin(users, eq(users.id, boardVersions.createdBy))
      .where(where)
      .orderBy(desc(boardVersions.createdAt))
      .limit(LIST_LIMIT);
    return rows.map(({ id, label, createdAt, authorId, authorName }) => ({
      id,
      label,
      createdBy: authorId === null ? null : { id: authorId, name: authorName! },
      createdAt: createdAt.toISOString(),
    }));
  }

  app.get(
    '/boards/:id/versions',
    {
      preHandler: editor,
      schema: { params: idParamsSchema, response: { 200: z.array(versionSchema) } },
    },
    (request) => listVersions(eq(boardVersions.boardId, request.params.id)),
  );

  app.post(
    '/boards/:id/versions',
    {
      preHandler: editor,
      schema: {
        params: idParamsSchema,
        body: createVersionBodySchema,
        response: { 201: versionSchema },
      },
    },
    async (request, reply) => {
      const { id } = await sync.saveVersion(request.params.id, {
        label: request.body.label,
        createdBy: request.userId,
      });
      const [version] = await listVersions(eq(boardVersions.id, id));
      // Only a board deleted this very moment takes its versions with it.
      if (!version) throw new HttpError(404, 'Board not found');
      return reply.code(201).send(version);
    },
  );

  app.get(
    '/boards/:id/versions/:versionId/objects',
    {
      preHandler: editor,
      schema: { params: versionParamsSchema, response: { 200: objectsResponseSchema } },
    },
    async (request) => {
      const { id, versionId } = request.params;
      const [version] = await db
        .select({ state: boardVersions.state })
        .from(boardVersions)
        .where(and(eq(boardVersions.id, versionId), eq(boardVersions.boardId, id)));
      if (!version) throw new HttpError(404, 'Version not found');
      return { objects: decodeBoardState(version.state) };
    },
  );
};
