// The caller's own notifications, from boards they can still open.
import {
  boardMembers,
  boards,
  notifications,
  workspaceMembers,
  workspaces,
  type Db,
} from '@mirro/db';
import {
  markReadBodySchema,
  notificationPayloadSchema,
  notificationsResponseSchema,
} from '@mirro/shared';
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { RouteContext } from './context.js';

const LIST_LIMIT = 50;

/**
 * The user's notifications, without those of boards they have lost access to: an excerpt would
 * leak. Any of the three ways in gives at least read access.
 */
function visibleTo(db: Db, userId: string) {
  const openBoards = db
    .select({ id: sql<string>`${boards.id}::text` })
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
      or(
        eq(workspaces.ownerId, userId),
        isNotNull(workspaceMembers.userId),
        isNotNull(boardMembers.userId),
      ),
    );
  return and(
    eq(notifications.userId, userId),
    eq(notifications.kind, 'mention'),
    inArray(sql`${notifications.payload}->>'boardId'`, openBoards),
  );
}

export const notificationRoutes: FastifyPluginAsyncZod<RouteContext> = async (
  app,
  { db, auth },
) => {
  app.addHook('onRequest', auth.authenticate);

  app.get(
    '/notifications',
    { schema: { response: { 200: notificationsResponseSchema } } },
    async (request) => {
      const visible = visibleTo(db, request.userId);
      const [rows, unread] = await Promise.all([
        db
          .select()
          .from(notifications)
          .where(visible)
          .orderBy(desc(notifications.createdAt))
          .limit(LIST_LIMIT),
        db
          .select({ payload: notifications.payload })
          .from(notifications)
          .where(and(visible, isNull(notifications.readAt))),
      ]);
      return {
        notifications: rows.flatMap((row) => {
          const payload = notificationPayloadSchema.safeParse(row.payload);
          if (!payload.success) return [];
          return {
            id: row.id,
            kind: 'mention' as const,
            payload: payload.data,
            readAt: row.readAt?.toISOString() ?? null,
            createdAt: row.createdAt.toISOString(),
          };
        }),
        // Counted here, so that a row that is skipped above is not counted either.
        unread: unread.filter((row) => notificationPayloadSchema.safeParse(row.payload).success)
          .length,
      };
    },
  );

  app.post(
    '/notifications/read',
    { schema: { body: markReadBodySchema, response: { 204: z.void() } } },
    async (request, reply) => {
      const { ids } = request.body;
      await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            visibleTo(db, request.userId),
            isNull(notifications.readAt),
            ids && inArray(notifications.id, ids),
          ),
        );
      return reply.code(204).send();
    },
  );
};
