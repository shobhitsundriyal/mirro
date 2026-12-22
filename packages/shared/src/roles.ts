import { z } from 'zod';

/** Ordered from least to most privileged. @mirro/db builds its pg enum from this. */
export const ROLES = ['viewer', 'commenter', 'editor', 'owner'] as const;

export const roleSchema = z.enum(ROLES);

export type Role = z.infer<typeof roleSchema>;

export function hasRole(role: Role, min: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(min);
}

export const canEdit = (role: Role): boolean => hasRole(role, 'editor');
export const canComment = (role: Role): boolean => hasRole(role, 'commenter');
/** Manage members and share links. */
export const canManage = (role: Role): boolean => hasRole(role, 'owner');
