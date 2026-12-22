// The places in a workspace, and the locks that keep parallel requests from overfilling it.
// Take the email lock first and the workspace lock second, so that two requests cannot deadlock.
import { boardMembers, boards, invites, workspaceMembers, workspaces, type Db } from '@mirro/db';
import { MAX_WORKSPACE_MEMBERS } from '@mirro/shared';
import { eq, sql } from 'drizzle-orm';
import { HttpError } from '../errors.js';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Held until commit. Adding someone by email and signing up with it take turns, so an invite
 * is never stored for an account that is being made at that moment.
 */
export async function lockEmail(tx: Tx, email: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${email}, 0))`);
}

/**
 * Call before giving a person or an email access to a workspace or one of its boards. Returns
 * if they already have a place or one is free, and keeps the workspace locked until commit.
 */
export async function takeSeat(
  tx: Tx,
  workspaceId: string,
  who: { userId: string } | { email: string },
): Promise<void> {
  const [workspace] = await tx
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('no key update');
  if (!workspace) throw new HttpError(404, 'Workspace not found');
  const key = 'userId' in who ? who.userId : who.email;
  if (key === workspace.ownerId) return;
  // One statement, so a signup that turns an invite into a membership cannot slip between.
  const { rows } = await tx.execute<{ taken: number; counted: boolean }>(sql`
    with people as (
      select ${workspaceMembers.userId}::text as who from ${workspaceMembers}
        where ${workspaceMembers.workspaceId} = ${workspaceId}
      union
      select ${boardMembers.userId}::text from ${boardMembers}
        inner join ${boards} on ${boards.id} = ${boardMembers.boardId}
        where ${boards.workspaceId} = ${workspaceId}
      union
      select ${invites.email} from ${invites} where ${invites.workspaceId} = ${workspaceId}
    )
    select
      count(*) filter (where who <> ${workspace.ownerId})::int as taken,
      coalesce(bool_or(who = ${key}), false) as counted
    from people
  `);
  const { taken, counted } = rows[0]!;
  if (!counted && taken >= MAX_WORKSPACE_MEMBERS) {
    throw new HttpError(
      409,
      `A workspace can have at most ${MAX_WORKSPACE_MEMBERS} members besides its creator`,
    );
  }
}
