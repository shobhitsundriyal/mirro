// Node and worker only, exposed as `@mirro/shared/token`. Kept out of the browser entry.
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';

const ISSUER = 'mirro';
const AUDIENCE = 'mirro';
const ALGORITHM = 'HS256';

const claimsSchema = z.object({ sub: z.uuid() });

const key = (secret: string) => new TextEncoder().encode(secret);

export async function signToken(userId: string, secret: string, expiresIn = '7d'): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(userId)
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setExpirationTime(expiresIn)
    .sign(key(secret));
}

/** Returns the user id, or null for any failure. The reason is deliberately not reported. */
export async function verifyToken(token: string, secret: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
      audience: AUDIENCE,
      requiredClaims: ['exp', 'sub'],
    });
    const claims = claimsSchema.safeParse(payload);
    return claims.success ? claims.data.sub : null;
  } catch {
    return null;
  }
}
