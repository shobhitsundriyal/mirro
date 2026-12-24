// What the sync server says over the socket, checked before anything acts on it.
import { statelessMessageSchema, type StatelessMessage } from '@mirro/shared';

export function parseStateless(payload: string): StatelessMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return null;
  }
  const parsed = statelessMessageSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}
