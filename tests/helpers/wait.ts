import { setTimeout as sleep } from 'node:timers/promises';

/** Polls until `check` returns something truthy, and returns it. */
export async function waitFor<T>(
  check: () => T | Promise<T>,
  label = 'condition',
  timeoutMs = 8_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(10);
  }
}
