import { describe, expect, it } from 'vitest';

import {
  createShareLinkBodySchema,
  emailSchema,
  loginBodySchema,
  nameSchema,
  shareLinkRoleSchema,
  signupBodySchema,
  titleSchema,
} from './api';

describe('normalising schemas', () => {
  it('trims and lowercases email', () => {
    const result = emailSchema.safeParse('  Ada@Example.COM ');
    expect(result.success && result.data).toBe('ada@example.com');
  });

  it('rejects an invalid or over-long email', () => {
    expect(emailSchema.safeParse('not-an-email').success).toBe(false);
    expect(emailSchema.safeParse(`${'a'.repeat(250)}@x.io`).success).toBe(false);
  });

  it('trims names and titles before checking length', () => {
    expect(nameSchema.safeParse('   ').success).toBe(false);
    expect(nameSchema.safeParse(` ${'a'.repeat(80)} `).success).toBe(true);
    expect(nameSchema.safeParse('a'.repeat(81)).success).toBe(false);
    expect(titleSchema.safeParse(`  ${'t'.repeat(200)}  `).success).toBe(true);
    expect(titleSchema.safeParse('t'.repeat(201)).success).toBe(false);
  });
});

describe('auth bodies', () => {
  it('enforces password limits on signup only', () => {
    const base = { email: 'a@b.co', name: 'Ada' };
    expect(signupBodySchema.safeParse({ ...base, password: 'short' }).success).toBe(false);
    expect(signupBodySchema.safeParse({ ...base, password: 'p'.repeat(8) }).success).toBe(true);
    expect(signupBodySchema.safeParse({ ...base, password: 'p'.repeat(129) }).success).toBe(false);
    expect(loginBodySchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
  });
});

describe('share links', () => {
  it('never allows an owner share link', () => {
    expect(shareLinkRoleSchema.safeParse('owner').success).toBe(false);
    expect(shareLinkRoleSchema.safeParse('editor').success).toBe(true);
    expect(createShareLinkBodySchema.safeParse({ role: 'owner' }).success).toBe(false);
  });

  it('accepts an ISO datetime with an offset, or null, or no expiry', () => {
    const role = 'viewer';
    expect(
      createShareLinkBodySchema.safeParse({ role, expiresAt: '2030-01-01T00:00:00Z' }).success,
    ).toBe(true);
    expect(createShareLinkBodySchema.safeParse({ role, expiresAt: null }).success).toBe(true);
    expect(createShareLinkBodySchema.safeParse({ role }).success).toBe(true);
    expect(createShareLinkBodySchema.safeParse({ role, expiresAt: 'tomorrow' }).success).toBe(
      false,
    );
  });
});
