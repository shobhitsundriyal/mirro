import { constants, copyFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = resolve(root, '.env');
const examplePath = resolve(root, '.env.example');

if (existsSync(envPath)) {
  console.log('.env already exists, leaving it unchanged');
} else {
  // COPYFILE_EXCL makes the copy fail rather than overwrite, so an existing .env is never replaced.
  copyFileSync(examplePath, envPath, constants.COPYFILE_EXCL);
  console.log('Created .env from .env.example');
}
