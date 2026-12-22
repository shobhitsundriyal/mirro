import { z } from 'zod';

const webEnvSchema = z.object({
  VITE_API_URL: z.url(),
  VITE_SYNC_URL: z.url(),
});

const parsed = webEnvSchema.safeParse(import.meta.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
    .join('\n');
  throw new Error(`Invalid web environment. Check the root .env file:\n${issues}`);
}

export const env = parsed.data;
