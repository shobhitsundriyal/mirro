import { describe, expect, it } from 'vitest';

import { effectiveBoardRole } from './access';

describe('effectiveBoardRole', () => {
  it.each([
    [
      'workspace owner beats a viewer board role',
      { isWorkspaceOwner: true, workspaceRole: null, boardRole: 'viewer' },
      'owner',
    ],
    [
      'workspace owner member is owner everywhere',
      { isWorkspaceOwner: false, workspaceRole: 'owner', boardRole: 'viewer' },
      'owner',
    ],
    [
      'explicit board role below workspace role wins',
      { isWorkspaceOwner: false, workspaceRole: 'editor', boardRole: 'viewer' },
      'viewer',
    ],
    [
      'explicit board role above workspace role wins',
      { isWorkspaceOwner: false, workspaceRole: 'viewer', boardRole: 'editor' },
      'editor',
    ],
    [
      'workspace role applies without a board role',
      { isWorkspaceOwner: false, workspaceRole: 'commenter', boardRole: null },
      'commenter',
    ],
    [
      'board role applies outside the workspace',
      { isWorkspaceOwner: false, workspaceRole: null, boardRole: 'editor' },
      'editor',
    ],
    ['no access at all', { isWorkspaceOwner: false, workspaceRole: null, boardRole: null }, null],
  ] as const)('%s', (_name, input, expected) => {
    expect(effectiveBoardRole({ ...input })).toBe(expected);
  });
});
