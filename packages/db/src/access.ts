import type { Role } from '@mirro/shared/roles';
import { and, eq } from 'drizzle-orm';

import type { Db } from './index';
import { boardMembers, boards, workspaceMembers, workspaces } from './schema';

export interface BoardRoleInputs {
  isWorkspaceOwner: boolean;
  workspaceRole: Role | null;
  boardRole: Role | null;
}

/**
 * Workspace owners and workspace 'owner' members own every board. Otherwise an explicit
 * board role wins, even when it is lower than the workspace role.
 */
export function effectiveBoardRole({
  isWorkspaceOwner,
  workspaceRole,
  boardRole,
}: BoardRoleInputs): Role | null {
  if (isWorkspaceOwner || workspaceRole === 'owner') return 'owner';
  return boardRole ?? workspaceRole;
}

export async function getBoardAccess(
  db: Db,
  userId: string,
  boardId: string,
): Promise<{ exists: boolean; role: Role | null }> {
  // One row at most: both member tables have (parent, user) primary keys.
  // The workspace join is inner because boards.workspace_id is a non-null foreign key.
  const [row] = await db
    .select({
      ownerId: workspaces.ownerId,
      workspaceRole: workspaceMembers.role,
      boardRole: boardMembers.role,
    })
    .from(boards)
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .leftJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, boards.workspaceId),
        eq(workspaceMembers.userId, userId),
      ),
    )
    .leftJoin(
      boardMembers,
      and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, userId)),
    )
    .where(eq(boards.id, boardId))
    .limit(1);

  if (!row) return { exists: false, role: null };
  return {
    exists: true,
    role: effectiveBoardRole({
      isWorkspaceOwner: row.ownerId === userId,
      workspaceRole: row.workspaceRole,
      boardRole: row.boardRole,
    }),
  };
}

export async function getBoardRole(db: Db, userId: string, boardId: string): Promise<Role | null> {
  return (await getBoardAccess(db, userId, boardId)).role;
}

export async function getWorkspaceRole(
  // Also takes a transaction.
  db: Pick<Db, 'select'>,
  userId: string,
  workspaceId: string,
): Promise<{ exists: boolean; role: Role | null }> {
  const [row] = await db
    .select({ ownerId: workspaces.ownerId, memberRole: workspaceMembers.role })
    .from(workspaces)
    .leftJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, userId)),
    )
    .where(eq(workspaces.id, workspaceId))
    .limit(1);

  if (!row) return { exists: false, role: null };
  const role: Role | null = row.ownerId === userId ? 'owner' : row.memberRole;
  return { exists: true, role };
}
