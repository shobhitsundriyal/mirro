import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

import { signToken, verifyToken } from './token';

const USER = crypto.randomUUID();
const OTHER_USER = crypto.randomUUID();
const SECRET = 'x'.repeat(32);
const OTHER_SECRET = 'y'.repeat(32);

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

const now = () => Math.floor(Date.now() / 1000);

/** Signs arbitrary claims, so each failure case can be produced on purpose. */
function mint(
  claims: {
    sub?: string;
    aud?: string;
    iss?: string;
    exp?: number | null;
    alg?: 'HS256' | 'HS512';
  } = {},
  secret = SECRET,
): Promise<string> {
  const jwt = new SignJWT({})
    .setProtectedHeader({ alg: claims.alg ?? 'HS256' })
    .setIssuer(claims.iss ?? 'mirro')
    .setAudience(claims.aud ?? 'mirro')
    .setIssuedAt();
  if (claims.sub !== undefined) jwt.setSubject(claims.sub);
  if (claims.exp !== null) jwt.setExpirationTime(claims.exp ?? now() + 3600);
  return jwt.sign(new TextEncoder().encode(secret));
}

describe('token', () => {
  it('round-trips a user id', async () => {
    const token = await signToken(USER, SECRET);
    expect(await verifyToken(token, SECRET)).toBe(USER);
  });

  it('rejects a token signed with another secret', async () => {
    const token = await signToken(USER, OTHER_SECRET);
    expect(await verifyToken(token, SECRET)).toBeNull();
  });

  it('rejects an expired token', async () => {
    const token = await mint({ sub: USER, exp: now() - 60 });
    expect(await verifyToken(token, SECRET)).toBeNull();
  });

  it('rejects a token for another audience', async () => {
    const token = await mint({ sub: USER, aud: 'someone-else' });
    expect(await verifyToken(token, SECRET)).toBeNull();
  });

  it('rejects a token from another issuer', async () => {
    const token = await mint({ sub: USER, iss: 'someone-else' });
    expect(await verifyToken(token, SECRET)).toBeNull();
  });

  it('rejects a token without an expiry', async () => {
    const token = await mint({ sub: USER, exp: null });
    expect(await verifyToken(token, SECRET)).toBeNull();
  });

  it('rejects an HS512 token even when signed with the right secret', async () => {
    const token = await mint({ sub: USER, alg: 'HS512' });
    expect(await verifyToken(token, SECRET)).toBeNull();
  });

  it('rejects a token whose payload was changed', async () => {
    const [header, , signature] = (await signToken(USER, SECRET)).split('.');
    const forged = b64url({ sub: OTHER_USER, iss: 'mirro', aud: 'mirro', exp: now() + 3600 });
    expect(await verifyToken(`${header}.${forged}.${signature}`, SECRET)).toBeNull();
  });

  it('rejects an alg none token with no signature', async () => {
    const claims = { sub: USER, iss: 'mirro', aud: 'mirro', exp: now() + 3600, iat: now() };
    expect(
      await verifyToken(`${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(claims)}.`, SECRET),
    ).toBeNull();
  });

  it('rejects garbage', async () => {
    for (const value of ['', 'abc', 'a.b.c', 'not-a-token', '....']) {
      expect(await verifyToken(value, SECRET)).toBeNull();
    }
  });

  it('rejects a subject that is not a uuid', async () => {
    const token = await mint({ sub: 'not-a-uuid' });
    expect(await verifyToken(token, SECRET)).toBeNull();
  });
});
