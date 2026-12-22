import { randomBytes } from 'node:crypto';
import { boardMembers, invites, users, workspaceMembers, workspaces } from '@mirro/db';
import { authResponseSchema, loginBodySchema, signupBodySchema, userSchema } from '@mirro/shared';
import { signToken } from '@mirro/shared/token';
import { hash, verify } from '@node-rs/argon2';
import { DrizzleQueryError, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { HttpError } from '../errors.js';
import { emailIs, type RouteContext } from './context.js';
import { lockEmail } from './seats.js';

const isUniqueViolation = (error: unknown) =>
  error instanceof DrizzleQueryError &&
  (error.cause as { code?: string } | undefined)?.code === '23505';

export const authRoutes: FastifyPluginAsyncZod<RouteContext & { rateLimitMax: number }> = async (
  app,
  { db, jwtSecret, auth, rateLimitMax },
) => {
  const config = { rateLimit: { max: rateLimitMax, timeWindow: '1 minute' } };
  // Verified against when the email is unknown, so both failures take the same time.
  const dummyHash = await hash(randomBytes(32));

  app.post(
    '/auth/signup',
    { config, schema: { body: signupBodySchema, response: { 201: authResponseSchema } } },
    async (request, reply) => {
      const { email, name, password } = request.body;
      const passwordHash = await hash(password);
      let user;
      try {
        user = await db.transaction(async (tx) => {
          // So that no invite can be stored for this email while the account is being made.
          await lockEmail(tx, email);
          const [created] = await tx
            .insert(users)
            .values({ email, name, passwordHash })
            .returning({ id: users.id, email: users.email, name: users.name });
          const [workspace] = await tx
            .insert(workspaces)
            .values({ name: `${name}'s workspace`, ownerId: created!.id })
            .returning({ id: workspaces.id });
          await tx
            .insert(workspaceMembers)
            .values({ workspaceId: workspace!.id, userId: created!.id, role: 'owner' });
          // Invites already hold their place under the member limit, so none is checked here.
          const claimed = await tx.delete(invites).where(eq(invites.email, email)).returning();
          for (const { workspaceId, boardId, role } of claimed) {
            if (boardId) {
              await tx.insert(boardMembers).values({ boardId, userId: created!.id, role });
            } else {
              await tx.insert(workspaceMembers).values({ workspaceId, userId: created!.id, role });
            }
          }
          return created!;
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new HttpError(409, 'That email is already registered');
        throw error;
      }
      return reply.code(201).send({ token: await signToken(user.id, jwtSecret), user });
    },
  );

  app.post(
    '/auth/login',
    { config, schema: { body: loginBodySchema, response: { 200: authResponseSchema } } },
    async (request) => {
      const { email, password } = request.body;
      const [user] = await db.select().from(users).where(emailIs(email));
      // verify() rejects for a stored value that is not a hash (eval users have none).
      const valid = await verify(user?.passwordHash ?? dummyHash, password).catch(() => false);
      if (!user || !valid) throw new HttpError(401, 'Wrong email or password');
      return { token: await signToken(user.id, jwtSecret), user };
    },
  );

  app.get(
    '/auth/me',
    { onRequest: auth.authenticate, schema: { response: { 200: userSchema } } },
    async (request) => {
      const [user] = await db.select().from(users).where(eq(users.id, request.userId));
      if (!user) throw new HttpError(401, 'Authentication required');
      return user;
    },
  );
};
