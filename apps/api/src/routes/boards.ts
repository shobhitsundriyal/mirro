import {
  boardMembers,
  boards,
  effectiveBoardRole,
  getWorkspaceRole,
  workspaceMembers,
  workspaces,
} from '@mirro/db';
import {
  boardSchema,
  createBoardBodySchema,
  hasRole,
  MAX_BOARDS_PER_WORKSPACE,
  updateBoardBodySchema,
  type Role,
} from '@mirro/shared';
import { and, desc, eq, isNotNull, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpError, safeError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import type { RouteContext } from './context.js';

const listQuerySchema = z.object({ workspaceId: z.uuid().optional() });

const boardColumns = {
  id: boards.id,
  workspaceId: boards.workspaceId,
  title: boards.title,
  createdAt: boards.createdAt,
};

const toBoard = (
  row: { id: string; workspaceId: string; title: string; createdAt: Date },
  role: Role,
) => ({
  id: row.id,
  workspaceId: row.workspaceId,
  title: row.title,
  role,
  createdAt: row.createdAt.toISOString(),
});

export const boardRoutes: FastifyPluginAsyncZod<RouteContext> = async (app, { db, sync, auth }) => {
  app.addHook('onRequest', auth.authenticate);

  app.get(
    '/boards',
    { schema: { querystring: listQuerySchema, response: { 200: z.array(boardSchema) } } },
    async (request) => {
      const { userId } = request;
      const { workspaceId } = request.query;
      const rows = await db
        .select({
          ...boardColumns,
          ownerId: workspaces.ownerId,
          workspaceRole: workspaceMembers.role,
          boardRole: boardMembers.role,
        })
        .from(boards)
        .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
        .leftJoin(
          workspaceMembers,
          and(
            eq(workspaceMembers.workspaceId, boards.workspaceId),
            eq(workspaceMembers.userId, userId),
          ),
        )
        .leftJoin(
          boardMembers,
          and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, userId)),
        )
        .where(
          and(
            or(
              eq(workspaces.ownerId, userId),
              isNotNull(workspaceMembers.userId),
              isNotNull(boardMembers.userId),
            ),
            workspaceId ? eq(boards.workspaceId, workspaceId) : undefined,
          ),
        )
        .orderBy(desc(boards.createdAt));
      return rows.map((row) =>
        toBoard(
          row,
          effectiveBoardRole({
            isWorkspaceOwner: row.ownerId === userId,
            workspaceRole: row.workspaceRole,
            boardRole: row.boardRole,
          })!,
        ),
      );
    },
  );

  app.post(
    '/boards',
    { schema: { body: createBoardBodySchema, response: { 201: boardSchema } } },
    async (request, reply) => {
      const { workspaceId, title } = request.body;
      // The workspace id is in the body, so the params-based preHandler does not apply.
      const { exists, role } = await getWorkspaceRole(db, request.userId, workspaceId);
      if (!exists) throw new HttpError(404, 'Workspace not found');
      if (!role || !hasRole(role, 'editor')) {
        throw new HttpError(403, 'You do not have permission to do this');
      }
      const board = await db.transaction(async (tx) => {
        // Locked so that two parallel requests cannot both take the last place.
        await tx
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for('no key update');
        const count = await tx.$count(boards, eq(boards.workspaceId, workspaceId));
        if (count >= MAX_BOARDS_PER_WORKSPACE) {
          throw new HttpError(
            409,
            `A workspace can have at most ${MAX_BOARDS_PER_WORKSPACE} boards`,
          );
        }
        const [created] = await tx
          .insert(boards)
          .values({ workspaceId, title, createdBy: request.userId })
          .returning(boardColumns);
        await tx
          .insert(boardMembers)
          .values({ boardId: created!.id, userId: request.userId, role: 'owner' });
        return created!;
      });
      return reply.code(201).send(toBoard(board, 'owner'));
    },
  );

  app.get(
    '/boards/:id',
    {
      preHandler: auth.requireBoardRole('viewer'),
      schema: { params: idParamsSchema, response: { 200: boardSchema } },
    },
    async (request) => {
      const [board] = await db
        .select(boardColumns)
        .from(boards)
        .where(eq(boards.id, request.params.id));
      if (!board) throw new HttpError(404, 'Board not found');
      return toBoard(board, request.role);
    },
  );

  app.patch(
    '/boards/:id',
    {
      preHandler: auth.requireBoardRole('editor'),
      schema: {
        params: idParamsSchema,
        body: updateBoardBodySchema,
        response: { 200: boardSchema },
      },
    },
    async (request) => {
      const [board] = await db
        .update(boards)
        .set({ title: request.body.title })
        .where(eq(boards.id, request.params.id))
        .returning(boardColumns);
      if (!board) throw new HttpError(404, 'Board not found');
      return toBoard(board, request.role);
    },
  );

  app.delete(
    '/boards/:id',
    {
      preHandler: auth.requireBoardRole('owner'),
      schema: { params: idParamsSchema, response: { 204: z.void() } },
    },
    async (request, reply) => {
      await db.delete(boards).where(eq(boards.id, request.params.id));
      try {
        await sync.closeBoard(request.params.id);
      } catch (error) {
        // The board is already gone, so the request has succeeded.
        request.log.error({ error: safeError(error) }, 'could not tell sync to close the board');
      }
      return reply.code(204).send();
    },
  );
};
