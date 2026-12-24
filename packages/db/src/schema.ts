// Loaded by drizzle-kit's own bundler: keep imports side-effect free and extensionless.
import { ROLES } from '@mirro/shared/roles';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
  // Copies, so callers never hold a view into pg's receive buffer.
  fromDriver: (value) => new Uint8Array(value),
});

const id = () => uuid('id').primaryKey().defaultRandom();
const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz('created_at').notNull().defaultNow();

export const boardRole = pgEnum('board_role', ROLES);
export const aiJobKind = pgEnum('ai_job_kind', [
  'cluster',
  'diagram',
  'summary',
  'critique',
  'ideas',
]);
export const aiJobStatus = pgEnum('ai_job_status', ['queued', 'running', 'succeeded', 'failed']);

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_email_lower_unique').on(sql`lower(${t.email})`)],
);

const userId = (name = 'user_id') => uuid(name).references(() => users.id, { onDelete: 'cascade' });
// For records that outlive the person who made them.
const authorRef = (name: string) => uuid(name).references(() => users.id, { onDelete: 'set null' });

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  // Restrict: deleting a user must not take other people's boards with it.
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  createdAt: createdAt(),
});

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: userId().notNull(),
    role: boardRole('role').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index('workspace_members_user_idx').on(t.userId),
  ],
);

export const boards = pgTable(
  'boards',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    createdBy: authorRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [index('boards_workspace_idx').on(t.workspaceId)],
);

const boardId = () =>
  uuid('board_id')
    .notNull()
    .references(() => boards.id, { onDelete: 'cascade' });

export const boardMembers = pgTable(
  'board_members',
  {
    boardId: boardId(),
    userId: userId().notNull(),
    role: boardRole('role').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.userId] }),
    index('board_members_user_idx').on(t.userId),
  ],
);

export const shareLinks = pgTable(
  'share_links',
  {
    token: text('token').primaryKey(),
    boardId: boardId(),
    role: boardRole('role').notNull(),
    expiresAt: timestamptz('expires_at'),
    revoked: boolean('revoked').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('share_links_board_idx').on(t.boardId),
    check('share_links_role_not_owner', sql`${t.role} <> 'owner'`),
  ],
);

// Access given to an email that has no account yet. Signing up with it turns these into
// memberships, so there is no link or token that someone else could use.
export const invites = pgTable(
  'invites',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Null for an invite to the whole workspace. */
    boardId: uuid('board_id').references(() => boards.id, { onDelete: 'cascade' }),
    /** Normalised by `emailSchema`, so lower case. */
    email: text('email').notNull(),
    role: boardRole('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('invites_workspace_board_email_unique')
      .on(t.workspaceId, t.boardId, t.email)
      .nullsNotDistinct(),
    index('invites_email_idx').on(t.email),
    index('invites_board_idx').on(t.boardId),
  ],
);

// bigint columns use mode 'number' throughout: sequence values stay well below 2^53.

export const boardSnapshots = pgTable('board_snapshots', {
  boardId: boardId().primaryKey(),
  seqUpto: bigint('seq_upto', { mode: 'number' }).notNull(),
  state: bytea('state').notNull(),
  createdAt: createdAt(),
});

export const boardUpdates = pgTable(
  'board_updates',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    boardId: boardId(),
    update: bytea('update').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('board_updates_board_id_idx').on(t.boardId, t.id)],
);

export const boardVersions = pgTable(
  'board_versions',
  {
    id: id(),
    boardId: boardId(),
    /** Null for automatic versions, as is createdBy. */
    label: text('label'),
    state: bytea('state').notNull(),
    createdBy: authorRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [index('board_versions_board_time_idx').on(t.boardId, t.createdAt)],
);

export const comments = pgTable(
  'comments',
  {
    id: id(),
    boardId: boardId(),
    // Objects live in Yjs, so there is nothing to reference. x/y is the fallback pin.
    objectId: text('object_id'),
    x: doublePrecision('x'),
    y: doublePrecision('y'),
    parentId: uuid('parent_id'),
    /** Null for AI comments (see isAi) and for deleted users. */
    authorId: authorRef('author_id'),
    isAi: boolean('is_ai').notNull().default(false),
    body: text('body').notNull(),
    resolved: boolean('resolved').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'comments_parent_fk',
      columns: [t.parentId],
      foreignColumns: [t.id],
    }).onDelete('cascade'),
    index('comments_board_idx').on(t.boardId, t.createdAt),
    index('comments_parent_idx').on(t.parentId),
  ],
);

export const mentions = pgTable(
  'mentions',
  {
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    userId: userId().notNull(),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.userId] })],
);

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: userId().notNull(),
    kind: text('kind').notNull(),
    payload: jsonb('payload').notNull(),
    readAt: timestamptz('read_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('notifications_unread_idx')
      .on(t.userId, t.createdAt)
      .where(sql`${t.readAt} is null`),
  ],
);

export const aiJobs = pgTable(
  'ai_jobs',
  {
    id: id(),
    boardId: boardId(),
    kind: aiJobKind('kind').notNull(),
    status: aiJobStatus('status').notNull().default('queued'),
    progress: integer('progress').notNull().default(0),
    input: jsonb('input').notNull(),
    result: jsonb('result'),
    error: text('error'),
    requestedBy: authorRef('requested_by'),
    createdAt: createdAt(),
  },
  (t) => [
    index('ai_jobs_board_idx').on(t.boardId, t.createdAt),
    check('ai_jobs_progress_range', sql`${t.progress} between 0 and 100`),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Workspace = typeof workspaces.$inferSelect;
export type NewWorkspace = typeof workspaces.$inferInsert;
export type WorkspaceMember = typeof workspaceMembers.$inferSelect;
export type NewWorkspaceMember = typeof workspaceMembers.$inferInsert;
export type Board = typeof boards.$inferSelect;
export type NewBoard = typeof boards.$inferInsert;
export type BoardMember = typeof boardMembers.$inferSelect;
export type NewBoardMember = typeof boardMembers.$inferInsert;
export type Invite = typeof invites.$inferSelect;
export type NewInvite = typeof invites.$inferInsert;
export type ShareLink = typeof shareLinks.$inferSelect;
export type NewShareLink = typeof shareLinks.$inferInsert;
export type BoardSnapshot = typeof boardSnapshots.$inferSelect;
export type NewBoardSnapshot = typeof boardSnapshots.$inferInsert;
export type BoardUpdate = typeof boardUpdates.$inferSelect;
export type NewBoardUpdate = typeof boardUpdates.$inferInsert;
export type BoardVersion = typeof boardVersions.$inferSelect;
export type NewBoardVersion = typeof boardVersions.$inferInsert;
export type Comment = typeof comments.$inferSelect;
export type NewComment = typeof comments.$inferInsert;
export type Mention = typeof mentions.$inferSelect;
export type NewMention = typeof mentions.$inferInsert;
export type Notification = typeof notifications.$inferSelect;
export type NewNotification = typeof notifications.$inferInsert;
export type AiJob = typeof aiJobs.$inferSelect;
export type NewAiJob = typeof aiJobs.$inferInsert;
