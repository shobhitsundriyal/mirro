import { Server } from '@hocuspocus/server';
import { createDb, pingDb } from '@mirro/db';
import pino from 'pino';
import { env } from './env.js';

const logger = pino({
  level: env.LOG_LEVEL,
  ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
});

const { pool } = createDb(env.DATABASE_URL);

try {
  await pingDb(pool);
  logger.info('database reachable');
} catch (err) {
  logger.error({ err }, 'database unreachable at startup');
}

// S0: no auth and no persistence yet. S1 adds onAuthenticate and onLoadDocument / onStoreDocument.
const server = new Server({ port: env.SYNC_PORT, stopOnSignals: false, quiet: true });

// Hocuspocus answers every plain HTTP request with "Welcome to Hocuspocus!" and its onRequest hook
// cannot end the response itself. So take over the request listener: /health is ours, and every
// other request goes to Hocuspocus unchanged.
server.httpServer.removeAllListeners('request');
server.httpServer.on('request', (req, res) => {
  const path = req.url?.split('?')[0];
  if (req.method === 'GET' && path === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  void server.requestHandler(req, res);
});

await server.listen(env.SYNC_PORT);
logger.info({ port: env.SYNC_PORT }, 'sync server listening');

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  try {
    await server.destroy();
    await pool.end();
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'shutdown failed');
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
