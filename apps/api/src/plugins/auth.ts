import { getBoardAccess, getWorkspaceRole, type Db } from '@mirro/db';
import { hasRole, type Role } from '@mirro/shared';
import { verifyToken } from '@mirro/shared/token';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `authenticate`. */
    userId: string;
    /** The caller's role on the board or workspace, set by the require*Role hooks. */
    role: Role;
  }
}

export const idParamsSchema = z.object({ id: z.uuid() });

type Lookup = (
  db: Db,
  userId: string,
  id: string,
) => Promise<{ exists: boolean; role: Role | null }>;

export function createAuth(db: Db, jwtSecret: string) {
  /** An onRequest hook, so anonymous callers get 401 before their input is looked at. */
  async function authenticate(request: FastifyRequest): Promise<void> {
    const [scheme, token] = request.headers.authorization?.split(' ') ?? [];
    const userId =
      scheme?.toLowerCase() === 'bearer' && token ? await verifyToken(token, jwtSecret) : null;
    if (!userId) throw new HttpError(401, 'Authentication required');
    request.userId = userId;
  }

  // preHandler hooks: they run after validation, so `:id` is already known to be a uuid.
  const requireRole = (lookup: Lookup, resource: string) => (min: Role) =>
    async function (request: FastifyRequest): Promise<void> {
      const { id } = request.params as z.infer<typeof idParamsSchema>;
      const { exists, role } = await lookup(db, request.userId, id);
      if (!exists) throw new HttpError(404, `${resource} not found`);
      if (!role || !hasRole(role, min)) {
        throw new HttpError(403, 'You do not have permission to do this');
      }
      request.role = role;
    };

  return {
    authenticate,
    requireBoardRole: requireRole(getBoardAccess, 'Board'),
    requireWorkspaceRole: requireRole(getWorkspaceRole, 'Workspace'),
  };
}

export type Auth = ReturnType<typeof createAuth>;
