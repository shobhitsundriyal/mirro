import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { loadEnv, logLevelSchema, nodeEnvSchema, portSchema } from './env';

const schema = z.object({
  NODE_ENV: nodeEnvSchema,
  PORT: portSchema(3000),
  LOG_LEVEL: logLevelSchema,
  SECRET: z.string().min(32),
});

describe('loadEnv', () => {
  afterEach(() => vi.restoreAllMocks());

  it('returns parsed values with defaults', () => {
    const SECRET = 'x'.repeat(32);
    expect(loadEnv(schema, { SECRET })).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      LOG_LEVEL: 'info',
      SECRET,
    });
    expect(loadEnv(schema, { SECRET, PORT: '8080' }).PORT).toBe(8080);
  });

  it('lists the bad variables without their values and exits', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });

    expect(() => loadEnv(schema, { SECRET: 'hunter2', PORT: '70000' })).toThrow('exit');
    expect(exit).toHaveBeenCalledWith(1);
    const output = String(error.mock.calls[0]?.[0]);
    expect(output).toContain('SECRET');
    expect(output).toContain('PORT');
    expect(output).not.toContain('hunter2');
    expect(output).not.toContain('70000');
  });
});
