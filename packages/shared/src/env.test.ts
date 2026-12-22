import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  loadEnv,
  logLevelSchema,
  nodeEnvSchema,
  portSchema,
  requireProductionSecrets,
  secretSchema,
} from './env';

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

describe('requireProductionSecrets', () => {
  afterEach(() => vi.restoreAllMocks());

  const secrets = {
    JWT_SECRET: 'a'.repeat(32),
    INTERNAL_SECRET: 'dev-only-internal-secret-change-me-0123456789',
  };

  it('does nothing outside production', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    expect(() => requireProductionSecrets({ NODE_ENV: 'development' }, secrets)).not.toThrow();
    expect(exit).not.toHaveBeenCalled();
  });

  it('passes in production when no secret is a dev placeholder', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    expect(() =>
      requireProductionSecrets({ NODE_ENV: 'production' }, { JWT_SECRET: 'a'.repeat(32) }),
    ).not.toThrow();
    expect(exit).not.toHaveBeenCalled();
  });

  it('names the placeholder variables without their values and exits', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });

    expect(() => requireProductionSecrets({ NODE_ENV: 'production' }, secrets)).toThrow('exit');
    expect(exit).toHaveBeenCalledWith(1);
    const output = String(error.mock.calls[0]?.[0]);
    expect(output).toContain('INTERNAL_SECRET');
    expect(output).not.toContain('JWT_SECRET');
    expect(output).not.toContain('dev-only-internal-secret-change-me');
  });

  it('secretSchema requires at least 32 characters', () => {
    expect(secretSchema.safeParse('x'.repeat(31)).success).toBe(false);
    expect(secretSchema.safeParse('x'.repeat(32)).success).toBe(true);
  });
});
