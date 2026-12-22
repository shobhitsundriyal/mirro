import { randomBytes } from 'node:crypto';
import { boardMembers, boards, getBoardAccess, shareLinks } from '@mirro/db';
import {
  createShareLinkBodySchema,
  hasRole,
  joinResponseSchema,
  shareLinkSchema,
} from '@mirro/shared';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import { notifyAccessChanged, type RouteContext } from './context.js';
import { takeSeat } from './seats.js';

const tokenSchema = z.string().min(1).max(128);

const toShareLink = (link: typeof shareLinks.$inferSelect) => ({
  token: link.token,
  role: link.role,
  expiresAt: link.expiresAt?.toISOString() ?? null,
  revoked: link.revoked,
  createdAt: link.createdAt.toISOString(),
});

export const shareLinkRoutes: FastifyPluginAsyncZod<RouteContext> = async (
  app,
  { db, sync, auth },
) => {
  app.addHook('onRequest', auth.authenticate);

  app.get(
    '/boards/:id/share-links',
    {
      preHandler: auth.requireBoardRole('owner'),
      schema: { params: idParamsSchema, response: { 200: z.array(shareLinkSchema) } },
    },
    async (request) => {
      const links = await db
        .select()
        .from(shareLinks)
        .where(eq(shareLinks.boardId, request.params.id))
        .orderBy(desc(shareLinks.createdAt));
      return links.map(toShareLink);
    },
  );

  app.post(
    '/boards/:id/share-links',
    {
      preHandler: auth.requireBoardRole('owner'),
      schema: {
        params: idParamsSchema,
        body: createShareLinkBodySchema,
        response: { 201: shareLinkSchema },
      },
    },
    async (request, reply) => {
      const { role, expiresAt } = request.body;
      const [link] = await db
        .insert(shareLinks)
        .values({
          token: randomBytes(32).toString('base64url'),
          boardId: request.params.id,
          role,
          expiresAt: expiresAt ? new Date(expiresAt) : null,
        })
        .returning();
      return reply.code(201).send(toShareLink(link!));
    },
  );

  app.delete(
    '/boards/:id/share-links/:token',
    {
      preHandler: auth.requireBoardRole('owner'),
      schema: {
        params: z.object({ id: z.uuid(), token: tokenSchema }),
        response: { 204: z.void() },
      },
    },
    async (request, reply) => {
      const revoked = await db
        .update(shareLinks)
        .set({ revoked: true })
        .where(
          and(
            eq(shareLinks.boardId, request.params.id),
            eq(shareLinks.token, request.params.token),
          ),
        )
        .returning({ boardId: shareLinks.boardId });
      if (revoked.length === 0) throw new HttpError(404, 'Share link not found');
      return reply.code(204).send();
    },
  );

  app.post(
    '/share-links/:token/join',
    {
      schema: {
        params: z.object({ token: tokenSchema }),
        response: { 200: joinResponseSchema },
      },
    },
    async (request) => {
      const { userId } = request;
      const [link] = await db
        .select({
          boardId: shareLinks.boardId,
          role: shareLinks.role,
          workspaceId: boards.workspaceId,
        })
        .from(shareLinks)
        .innerJoin(boards, eq(boards.id, shareLinks.boardId))
        .where(
          and(
            eq(shareLinks.token, request.params.token),
            eq(shareLinks.revoked, false),
            or(isNull(shareLinks.expiresAt), gt(shareLinks.expiresAt, new Date())),
          ),
        );
      if (!link) throw new HttpError(404, 'Share link not found');
      const { boardId } = link;

      const current = (await getBoardAccess(db, userId, boardId)).role;
      if (current && hasRole(current, link.role)) return { boardId, role: current };

      await db.transaction(async (tx) => {
        // A link must not get someone into a full workspace. Those already in it pass.
        await takeSeat(tx, link.workspaceId, { userId });
        await tx
          .insert(boardMembers)
          .values({ boardId, userId, role: link.role })
          .onConflictDoUpdate({
            target: [boardMembers.boardId, boardMembers.userId],
            set: { role: link.role },
            // The enum is declared least to most privileged, so a concurrent grant is never lowered.
            setWhere: sql`${boardMembers.role} < excluded.role`,
          });
      });
      await notifyAccessChanged(sync, request, userId);
      const { role } = await getBoardAccess(db, userId, boardId);
      return { boardId, role: role! };
    },
  );
};
