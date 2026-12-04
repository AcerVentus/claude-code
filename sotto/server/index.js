// Entry point: reads configuration from the environment and starts the server.

import path from 'node:path';
import { createApp } from './app.js';

// Everything the server writes is for the service user only.
process.umask(0o077);

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    console.error(`${name} must be a positive integer, got "${raw}"`);
    process.exit(1);
  }
  return n;
}

const port = intEnv('PORT', 8080);
const host = process.env.HOST || '127.0.0.1';

const app = createApp({
  dataDir: path.resolve(process.env.SOTTO_DATA_DIR || 'data'),
  inviteCode: process.env.SOTTO_INVITE_CODE || null,
  trustProxy: ['1', 'true', 'yes'].includes((process.env.SOTTO_TRUST_PROXY ?? '').toLowerCase()),
  maxAttachmentBytes: intEnv('SOTTO_MAX_ATTACHMENT_MB', 16) * 1024 * 1024,
  retentionDays: intEnv('SOTTO_RETENTION_DAYS', 30),
});

try {
  await app.listen(port, host);
} catch (e) {
  console.error(`could not listen on ${host}:${port}: ${e.message}`);
  process.exit(1);
}

console.log(`Sotto is listening on http://${host}:${port}`);
console.log(`Data directory: ${app.config.dataDir}`);
if (app.config.inviteCode) console.log('Registration requires the invite code.');
if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
  console.log('Browsers only allow the cryptography Sotto needs on HTTPS pages: put a TLS proxy in front.');
}

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await app.close();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
