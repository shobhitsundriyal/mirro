import { appendFileSync, constants, copyFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = resolve(root, '.env');
const examplePath = resolve(root, '.env.example');

const KEY = /^([A-Za-z_][A-Za-z0-9_]*)=/;

if (!existsSync(envPath)) {
  // COPYFILE_EXCL makes the copy fail rather than overwrite, so an existing .env is never replaced.
  copyFileSync(examplePath, envPath, constants.COPYFILE_EXCL);
  console.log('Created .env from .env.example');
} else {
  // Only key names are read from .env: values are never parsed, changed or printed.
  const existing = readFileSync(envPath, 'utf8');
  const present = new Set(
    existing
      .split('\n')
      .map((line) => KEY.exec(line.trim())?.[1])
      .filter((name) => name !== undefined),
  );

  // Each missing key is appended with the comment lines directly above it in .env.example.
  const additions = [];
  let comments = [];
  for (const line of readFileSync(examplePath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      comments.push(trimmed);
    } else if (KEY.test(trimmed)) {
      const name = KEY.exec(trimmed)?.[1];
      if (name !== undefined && !present.has(name)) {
        additions.push({ name, block: [...comments, trimmed] });
      }
      comments = [];
    } else {
      comments = [];
    }
  }

  if (additions.length === 0) {
    console.log('.env already has every key from .env.example');
  } else {
    const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    const text = additions.map(({ block }) => block.join('\n')).join('\n');
    appendFileSync(envPath, `${separator}\n${text}\n`);
    console.log(`Added to .env: ${additions.map(({ name }) => name).join(', ')}`);
  }
}
