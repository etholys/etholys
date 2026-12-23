import crypto from 'node:crypto';
import fs from 'node:fs';

/** Shared node_modules cache key: first 16 hex of sha256(package-lock.json). */
export function lockKey(lockPath) {
  if (!fs.existsSync(lockPath)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(lockPath)).digest('hex').slice(0, 16);
}

export function schemaSha(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}
