import { describe, expect, it } from 'vitest';

import { canComment, canEdit, canManage, hasRole, ROLES, roleSchema } from './roles';

describe('roles', () => {
  it.each([
    ['owner', true, true, true],
    ['editor', true, true, false],
    ['commenter', false, true, false],
    ['viewer', false, false, false],
  ] as const)('%s', (role, edit, comment, manage) => {
    expect(canEdit(role)).toBe(edit);
    expect(canComment(role)).toBe(comment);
    expect(canManage(role)).toBe(manage);
  });

  it('orders roles', () => {
    ROLES.forEach((role, i) => {
      ROLES.forEach((min, j) => expect(hasRole(role, min)).toBe(i >= j));
    });
  });

  it('rejects unknown roles', () => {
    expect(roleSchema.safeParse('admin').success).toBe(false);
  });
});
