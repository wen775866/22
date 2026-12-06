import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import { WebSocketServer } from 'ws';
import { applyCORSHeaders, createApiRouter, isTrustedOrigin, normalizePublicURL } from './server/api.ts';
import { BookingManager } from './server/booking.ts';
import { Hub, WSConn } from './server/hub.ts';
import { applySecurityHeaders, clientIPFromRequest, cryptoIntn, maxWSMsgBytes, wsConnIPGuard } from './server/security.ts';
import { StorageManager } from './server/storage.ts';
import { nowMs } from './server/types.ts';

async function startServer() {
  const storage = new StorageManager();
  const portRaw = process.env.PORT || storage.getEnv('PORT') || '3000';
  const port = Number.parseInt(portRaw, 10) || 3000;

  const booking = new BookingManager(storage);
  const { prunedTables } = booking.initInventory();
  console.log(`[Booking Engine] Initialized multi-table train inventory (prunedTables=${prunedTables})`);

  const hub = new Hub(storage, booking);
  hub.startBackgroundLoops();

  const app = express();
  app.set('trust proxy', true);

  app.use((req, res, next) => {
    applySecurityHeaders(res);
    applyCORSHeaders(req, res, storage);
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/app-config.json', (req, res, next) => {
    storage.loadEnvFile();
    let envServerURL = '';
    for (const k of ['SERVER_URL', 'VITE_SERVER_URL']) {
      const v = storage.getEnv(k);
      if (v) {
        const norm = normalizePublicURL(v);
        if (norm) {
          envServerURL = norm;
          break;
        }
      }
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    if (envServerURL) {
      res.json({
        serverUrl: envServerURL,
        source: 'env',
        description: 'Resolved dynamically from runtime .env URL',
      });
      return;
    }
    next();
  });

  app.use('/api', createApiRouter(hub));

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const noStoreFiles = new Set([
      '/index.html',
      '/app-config.json',
      '/manifest.json',
      '/manifest.webmanifest',
      '/sw.js',
      '/registerSW.js',
    ]);
    app.use((req, res, next) => {
      if (noStoreFiles.has(req.path)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      }
      next();
    });
    app.use(
      express.static(distDir, {
        maxAge: '1h',
        index: false,
      }),
    );
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/ws') {
        res.status(404).end();
        return;
      }
      const indexPath = path.join(distDir, 'index.html');
      if (!fs.existsSync(indexPath)) {
        res
          .status(503)
          .type('text/plain; charset=utf-8')
          .send('Frontend dist/index.html missing. Run npm run build.');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(indexPath, (err) => {
        if (err) next(err);
      });
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: maxWSMsgBytes,
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      pathname = '/';
    }
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const origin = String(req.headers.origin || '').trim();
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
    if (origin && !isTrustedOrigin(origin, reqHost, storage)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const ip = clientIPFromRequest(req as unknown as express.Request);
    if (!wsConnIPGuard.acquire(ip)) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const socketID = `node-ws-${nowMs()}-${cryptoIntn(10000)}`;
      const wsConn = new WSConn(ws, socketID, ip);
      hub.registerClient(wsConn);

      ws.on('pong', () => {
        wsConn.lastHeartbeat = nowMs();
      });

      ws.on('message', (data, isBinary) => {
        wsConn.lastHeartbeat = nowMs();
        if (isBinary) return;
        const text = typeof data === 'string' ? data : data.toString('utf8');
        hub.handleMessage(wsConn, text);
      });

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        wsConnIPGuard.release(ip);
        hub.unregisterClient(wsConn);
      };

      ws.on('close', cleanup);
      ws.on('error', cleanup);
    });
  });

  server.listen(port, '0.0.0.0', () => {
    console.log('==================================================================');
    console.log(`  🀄 国粹棋牌全栈权威服务端已就绪 (http://0.0.0.0:${port})`);
    console.log(`  ⚡ WebSocket: ws://0.0.0.0:${port}/ws | Sandbox: ${storage.isOpenSandboxMode()}`);
    console.log('==================================================================');
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('[Server] Saving state and shutting down gracefully...');
    hub.stop();
    try {
      storage.flushSync();
    } catch (err) {
      console.error('[Server] FlushSync error:', err);
    }
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 4000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('[Server] Fatal startup error:', err);
  process.exit(1);
});
