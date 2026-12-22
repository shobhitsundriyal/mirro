// Who can open the board: people added by email, and share links. Only owners see this.
import {
  addMemberBodySchema,
  shareLinkRoleSchema,
  type Member,
  type ShareLink,
  type ShareLinkRole,
} from '@mirro/shared';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from 'react';

import { api, ApiError } from '../api';
import { ui } from '../ui';

const ROLE_LABELS: Record<ShareLinkRole, string> = {
  editor: 'Editor',
  commenter: 'Commenter',
  viewer: 'Viewer',
};

const messageOf = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.message : fallback;

const isActive = (link: ShareLink) =>
  !link.revoked && (link.expiresAt === null || Date.parse(link.expiresAt) > Date.now());

/** False once unmounted, so a late response is dropped. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

export function ShareDialog({
  boardId,
  userId,
  onClose,
}: {
  boardId: string;
  userId: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  const titleId = useId();
  const alive = useAlive();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // No close() on cleanup: its close event would arrive after StrictMode's remount and shut
  // the dialog. Removing the element closes it anyway.
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  // Focus falls to the body when the focused control is removed or disabled. Keys pressed
  // then must not reach the board's window shortcuts either.
  useEffect(() => {
    const block = (event: KeyboardEvent) => {
      if (event.target instanceof Node && !dialog.current?.contains(event.target)) {
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', block, true);
    return () => window.removeEventListener('keydown', block, true);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([api.members(boardId), api.shareLinks(boardId)])
      .then(([loadedMembers, loadedLinks]) => {
        if (!active) return;
        setMembers(loadedMembers);
        setLinks(loadedLinks.filter(isActive));
      })
      .catch((err: unknown) => {
        if (active) setLoadError(messageOf(err, 'Could not load sharing settings'));
      });
    return () => {
      active = false;
    };
  }, [boardId, attempt]);

  const reloadMembers = async () => {
    const loaded = await api.members(boardId);
    if (alive.current) setMembers(loaded);
    return loaded;
  };

  return (
    <dialog
      ref={dialog}
      className="share-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onKeyDown={(event) => event.stopPropagation()}
      // The content covers the whole dialog, so a click on the element itself is the backdrop.
      // Both ends must be there: a text selection dragged outside is not a click to close.
      onMouseDown={(event) => (pressedBackdrop.current = event.target === event.currentTarget)}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget) {
          event.currentTarget.close();
        }
      }}
      style={dialogStyle}
    >
      <div style={contentStyle}>
        <div style={lineStyle}>
          <h2 id={titleId} style={{ ...ui.heading, fontSize: 20, flex: 1 }}>
            Share board
          </h2>
          <button type="button" style={ui.secondaryButton} onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>

        {loadError ? (
          <>
            <p role="alert" style={ui.error}>
              {loadError}
            </p>
            <button
              type="button"
              style={ui.linkButton}
              onClick={() => {
                setLoadError(null);
                setAttempt(attempt + 1);
              }}
            >
              Try again
            </button>
          </>
        ) : !members || !links ? (
          <p style={ui.muted}>Loading…</p>
        ) : (
          <>
            <Invite boardId={boardId} onAdded={reloadMembers} />
            <Section title="People with access">
              <ul style={listStyle}>
                {members.map((member) => (
                  <MemberRow
                    key={member.userId}
                    boardId={boardId}
                    member={member}
                    isSelf={member.userId === userId}
                    onChanged={(changed) =>
                      setMembers(
                        (current) =>
                          current?.map((m) => (m.userId === changed.userId ? changed : m)) ?? null,
                      )
                    }
                    reload={reloadMembers}
                  />
                ))}
              </ul>
            </Section>
            <Links boardId={boardId} links={links} setLinks={setLinks} />
          </>
        )}
      </div>
    </dialog>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={sectionStyle}>
      <h3 style={{ margin: 0, fontSize: 15 }}>{title}</h3>
      {children}
    </section>
  );
}

function RoleSelect({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (role: ShareLinkRole) => void;
}) {
  return (
    <select
      className="input"
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => {
        const parsed = shareLinkRoleSchema.safeParse(event.target.value);
        if (parsed.success) onChange(parsed.data);
      }}
    >
      {Object.entries(ROLE_LABELS).map(([role, text]) => (
        <option key={role} value={role}>
          {text}
        </option>
      ))}
    </select>
  );
}

function Invite({ boardId, onAdded }: { boardId: string; onAdded: () => Promise<unknown> }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<ShareLinkRole>('editor');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useAlive();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = addMemberBodySchema.safeParse({ email, role });
    if (!body.success) {
      setError('Enter a valid email address');
      return;
    }
    setAdding(true);
    setError(null);
    try {
      await api.addMember(boardId, body.data);
      if (!alive.current) return;
      setEmail('');
      await onAdded();
    } catch (err) {
      if (!alive.current) return;
      setError(
        err instanceof ApiError && err.status === 404 && err.message === 'No user with that email'
          ? 'No account uses that email. They need to sign up first, or you can send them a link.'
          : messageOf(err, 'Could not add this person'),
      );
    } finally {
      if (alive.current) setAdding(false);
    }
  }

  return (
    <Section title="Invite people">
      <form noValidate onSubmit={submit} style={lineStyle}>
        <input
          className="input"
          type="email"
          aria-label="Email to invite"
          placeholder="Email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          style={{ flex: '1 1 200px', minWidth: 0 }}
        />
        <RoleSelect label="Role for the new person" value={role} onChange={setRole} />
        <button type="submit" style={ui.primaryButton} disabled={adding || !email.trim()}>
          Add
        </button>
      </form>
      {error && (
        <p role="alert" style={ui.error}>
          {error}
        </p>
      )}
    </Section>
  );
}

function MemberRow({
  boardId,
  member,
  isSelf,
  onChanged,
  reload,
}: {
  boardId: string;
  member: Member;
  isSelf: boolean;
  onChanged: (member: Member) => void;
  reload: () => Promise<Member[]>;
}) {
  const [busy, setBusy] = useState(false);
  // The role being saved. Cleared either way, so a failure shows the true value again.
  const [saving, setSaving] = useState<ShareLinkRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useAlive();

  async function changeRole(role: ShareLinkRole) {
    setBusy(true);
    setSaving(role);
    setError(null);
    try {
      const changed = await api.updateMember(boardId, member.userId, role);
      if (alive.current) onChanged(changed);
    } catch (err) {
      if (alive.current) setError(messageOf(err, 'Could not change the role'));
    } finally {
      if (alive.current) {
        setBusy(false);
        setSaving(null);
      }
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api.removeMember(boardId, member.userId);
      // Reloaded, not filtered out: a workspace member stays on with their workspace role.
      if (alive.current) await reload();
    } catch (err) {
      if (!alive.current) return;
      let message = messageOf(err, 'Could not remove this person');
      if (err instanceof ApiError && err.status === 404) {
        // Still listed after "not found" means there was no board role to remove.
        const current = await reload().catch(() => null);
        if (current?.some((m) => m.userId === member.userId)) {
          message = 'Their access comes from the workspace, so it can’t be removed here.';
        }
      }
      if (alive.current) setError(message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  return (
    <li style={rowStyle}>
      <div style={lineStyle}>
        <div style={{ flex: '1 1 180px', minWidth: 0, overflowWrap: 'anywhere' }}>
          <div style={{ fontSize: 14 }}>
            {member.name}
            {isSelf && <span style={{ color: 'var(--muted)' }}> (you)</span>}
          </div>
          <div style={{ ...ui.muted, fontSize: 13 }}>{member.email}</div>
        </div>
        {member.role === 'owner' ? (
          <span style={ui.muted}>Owner</span>
        ) : (
          <>
            <RoleSelect
              label={`Role for ${member.name}`}
              value={saving ?? member.role}
              disabled={busy}
              onChange={changeRole}
            />
            <button
              type="button"
              aria-label={`Remove ${member.name}`}
              style={{ ...ui.secondaryButton, color: 'var(--danger)' }}
              disabled={busy}
              onClick={remove}
            >
              Remove
            </button>
          </>
        )}
      </div>
      {error && (
        <p role="alert" style={ui.error}>
          {error}
        </p>
      )}
    </li>
  );
}

function Links({
  boardId,
  links,
  setLinks,
}: {
  boardId: string;
  links: ShareLink[];
  setLinks: (update: (current: ShareLink[] | null) => ShareLink[] | null) => void;
}) {
  const [role, setRole] = useState<ShareLinkRole>('editor');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useAlive();

  async function create() {
    setCreating(true);
    setError(null);
    try {
      const link = await api.createShareLink(boardId, role);
      // Newest first, as the API lists them.
      if (alive.current) setLinks((current) => [link, ...(current ?? [])]);
    } catch (err) {
      if (alive.current) setError(messageOf(err, 'Could not create a link'));
    } finally {
      if (alive.current) setCreating(false);
    }
  }

  return (
    <Section title="Share links">
      <div style={lineStyle}>
        <RoleSelect label="Role for the new link" value={role} onChange={setRole} />
        <button type="button" style={ui.secondaryButton} disabled={creating} onClick={create}>
          Create link
        </button>
      </div>
      {error && (
        <p role="alert" style={ui.error}>
          {error}
        </p>
      )}
      {links.length > 0 && (
        <>
          <ul style={listStyle}>
            {links.map((link, index) => (
              <LinkRow
                key={link.token}
                boardId={boardId}
                link={link}
                // Several links can share a role, so the number tells their controls apart.
                name={`${link.role} link ${index + 1}`}
                onRevoked={() =>
                  setLinks((current) => current?.filter((l) => l.token !== link.token) ?? null)
                }
              />
            ))}
          </ul>
          <p style={{ ...ui.muted, fontSize: 13 }}>
            Revoking a link does not remove people who already joined with it, and a removed person
            can come back through an active link.
          </p>
        </>
      )}
    </Section>
  );
}

function LinkRow({
  boardId,
  link,
  name,
  onRevoked,
}: {
  boardId: string;
  link: ShareLink;
  name: string;
  onRevoked: () => void;
}) {
  const url = `${location.origin}/s/${link.token}`;
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useAlive();

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      if (alive.current) setCopied(true);
    } catch {
      // Refused or unavailable: leave it selected, to be copied by hand.
      input.current?.focus();
      input.current?.select();
    }
  }

  async function revoke() {
    setBusy(true);
    setError(null);
    try {
      await api.revokeShareLink(boardId, link.token);
      if (alive.current) onRevoked();
    } catch (err) {
      if (alive.current) setError(messageOf(err, 'Could not revoke this link'));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  return (
    <li style={rowStyle}>
      <div style={lineStyle}>
        <span style={{ fontSize: 14, width: 84 }}>
          {link.role.slice(0, 1).toUpperCase() + link.role.slice(1)}
        </span>
        <input
          ref={input}
          className="input"
          readOnly
          aria-label={`Address of ${name}`}
          value={url}
          onFocus={(event) => event.target.select()}
          style={{ flex: '1 1 180px', minWidth: 0, fontSize: 13 }}
        />
        <button
          type="button"
          aria-label={copied ? `Copied ${name}` : `Copy ${name}`}
          style={ui.secondaryButton}
          onClick={copy}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button
          type="button"
          aria-label={`Revoke ${name}`}
          style={{ ...ui.secondaryButton, color: 'var(--danger)' }}
          disabled={busy}
          onClick={revoke}
        >
          Revoke
        </button>
      </div>
      {error && (
        <p role="alert" style={ui.error}>
          {error}
        </p>
      )}
    </li>
  );
}

const dialogStyle: CSSProperties = {
  width: 'calc(100vw - 32px)',
  maxWidth: 560,
  maxHeight: 'calc(100% - 32px)',
  boxSizing: 'border-box',
  overflowY: 'auto',
  padding: 0,
  border: '1px solid var(--border-soft)',
  borderRadius: 12,
  background: 'var(--surface)',
  color: 'var(--text)',
  boxShadow: 'var(--shadow-card)',
};

const contentStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 20,
  padding: 20,
};

const sectionStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8 };

const lineStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
};

const listStyle: CSSProperties = { ...sectionStyle, margin: 0, padding: 0, listStyle: 'none' };

const rowStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 };
