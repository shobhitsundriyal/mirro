// Emails that were given access before they had an account. Owners only.
import { invites } from '@mirro/db';
import { inviteSchema, type Invite, type Role } from '@mirro/shared';
import { and, asc, eq, isNull, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import type { RouteContext } from './context.js';
import { takeSeat, type Tx } from './seats.js';

const inviteParamsSchema = z.object({ id: z.uuid(), inviteId: z.uuid() });

const toInvite = (row: typeof invites.$inferSelect): Invite => ({
  id: row.id,
  email: row.email,
  role: row.role,
  createdAt: row.createdAt.toISOString(),
});

/** The caller must hold the email lock. A null `boardId` invites to the whole workspace. */
export async function storeInvite(
  tx: Tx,
  values: { workspaceId: string; boardId: string | null; email: string; role: Role },
): Promise<Invite> {
  await takeSeat(tx, values.workspaceId, { email: values.email });
  const [row] = await tx.insert(invites).values(values).onConflictDoNothing().returning();
  if (!row) throw new HttpError(409, 'Already invited');
  return toInvite(row);
}

export const inviteRoutes: FastifyPluginAsyncZod<RouteContext> = async (app, { db, auth }) => {
  app.addHook('onRequest', auth.authenticate);

  const onBoard = (boardId: string) => eq(invites.boardId, boardId);
  // Board invites carry the workspace id too, but are listed under their board only.
  const onWorkspace = (workspaceId: string) =>
    and(eq(invites.workspaceId, workspaceId), isNull(invites.boardId))!;

  const groups: {
    path: string;
    preHandler: ReturnType<typeof auth.requireBoardRole>;
    scope: (id: string) => SQL;
  }[] = [
    { path: '/boards/:id/invites', preHandler: auth.requireBoardRole('owner'), scope: onBoard },
    {
      path: '/workspaces/:id/invites',
      preHandler: auth.requireWorkspaceRole('owner'),
      scope: onWorkspace,
    },
  ];

  for (const { path, preHandler, scope } of groups) {
    app.get(
      path,
      { preHandler, schema: { params: idParamsSchema, response: { 200: z.array(inviteSchema) } } },
      async (request) => {
        const rows = await db
          .select()
          .from(invites)
          .where(scope(request.params.id))
          .orderBy(asc(invites.createdAt), asc(invites.id));
        return rows.map(toInvite);
      },
    );

    app.delete(
      `${path}/:inviteId`,
      { preHandler, schema: { params: inviteParamsSchema, response: { 204: z.void() } } },
      async (request, reply) => {
        const removed = await db
          .delete(invites)
          .where(and(scope(request.params.id), eq(invites.id, request.params.inviteId)))
          .returning({ id: invites.id });
        if (removed.length === 0) throw new HttpError(404, 'Invite not found');
        return reply.code(204).send();
      },
    );
  }
};
