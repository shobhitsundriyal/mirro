import { users, type Db } from '@mirro/db';
import { sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { safeError } from '../errors.js';
import type { Auth } from '../plugins/auth.js';
import type { SyncClient } from '@mirro/shared/sync-client';

export interface RouteContext {
  db: Db;
  sync: SyncClient;
  jwtSecret: string;
  auth: Auth;
}

/** `email` must already be normalised by `emailSchema`. */
export const emailIs = (email: string) => sql`lower(${users.email}) = ${email}`;

export async function userByEmail(db: Pick<Db, 'select'>, email: string) {
  const [user] = await db
    .select({ userId: users.id, email: users.email, name: users.name })
    .from(users)
    .where(emailIs(email));
  return user;
}

/** Call after commit. A failure is only logged: sync re-checks roles periodically anyway. */
export async function notifyAccessChanged(
  sync: SyncClient,
  request: FastifyRequest,
  userId: string,
): Promise<void> {
  try {
    await sync.accessChanged(userId);
  } catch (error) {
    request.log.error({ error: safeError(error), userId }, 'could not tell sync about access');
  }
}

/** Call after commit. A failure is only logged: browsers see the change when they next load. */
export async function notifyCommentsChanged(
  sync: SyncClient,
  request: FastifyRequest,
  boardId: string,
  notifyUserIds: string[],
): Promise<void> {
  try {
    await sync.commentsChanged(boardId, notifyUserIds);
  } catch (error) {
    request.log.error({ error: safeError(error), boardId }, 'could not tell sync about comments');
  }
}
