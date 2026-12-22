import { useEffect, useState, type CSSProperties } from 'react';
import { z } from 'zod';
import { env } from './env';

const healthResponseSchema = z.object({
  status: z.string(),
});

type HealthState =
  { kind: 'checking' } | { kind: 'reachable'; status: string } | { kind: 'unreachable' };

const chipStyle: CSSProperties = {
  position: 'fixed',
  bottom: 12,
  right: 12,
  padding: '4px 10px',
  borderRadius: 999,
  background: 'var(--surface)',
  boxShadow: 'var(--shadow-chip)',
  fontFamily: 'sans-serif',
  fontSize: 13,
  color: 'var(--text-soft)',
};

export function HealthChip() {
  const [health, setHealth] = useState<HealthState>({ kind: 'checking' });

  useEffect(() => {
    const controller = new AbortController();

    fetch(`${env.VITE_API_URL}/health`, { signal: controller.signal })
      .then(async (res) => {
        const parsed = healthResponseSchema.safeParse(await res.json());
        setHealth(
          parsed.success
            ? { kind: 'reachable', status: parsed.data.status }
            : { kind: 'unreachable' },
        );
      })
      .catch(() => {
        // An aborted request means the component unmounted, so there is nothing to update.
        if (!controller.signal.aborted) setHealth({ kind: 'unreachable' });
      });

    return () => controller.abort();
  }, []);

  const label =
    health.kind === 'checking'
      ? 'API: checking…'
      : health.kind === 'reachable'
        ? `API: ${health.status}`
        : 'API: unreachable';

  return <div style={chipStyle}>{label}</div>;
}
