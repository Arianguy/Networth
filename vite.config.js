import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { defineConfig } from 'vite';
import { portfolioApi } from './src/worker.js';

export default defineConfig(async ({ command }) => ({
  server: { host: '127.0.0.1', cors: false },
  plugins: command === 'build' && process.env.NETWORTH_CLOUDFLARE_BUILD === '1'
    ? [(await import('@cloudflare/vite-plugin')).cloudflare()] : [{
    name: 'local-portfolio-api',
    configureServer(server) {
      mkdirSync('.local', { recursive: true });
      const sqlite = new DatabaseSync('.local/portfolio.sqlite');
      const directory = new URL('./migrations/', import.meta.url);
      const version = sqlite.prepare('PRAGMA user_version').get().user_version;
      for (const file of readdirSync(directory).filter(name => /^\d+_.*\.sql$/.test(name)).sort()) {
        const migration = Number(file.split('_')[0]);
        if (migration <= version) continue;
        sqlite.exec('BEGIN');
        try {
          sqlite.exec(readFileSync(new URL(file, directory), 'utf8'));
          sqlite.exec(`PRAGMA user_version = ${migration}`);
          sqlite.exec('COMMIT');
        } catch (error) {
          sqlite.exec('ROLLBACK');
          sqlite.close();
          throw error;
        }
      }
      server.httpServer.once('close', () => sqlite.close());
      const database = {
        prepare(sql) {
          const statement = sqlite.prepare(sql);
          function bind(...values) {
            return {
              all: () => ({ results: statement.all(...values) }),
              run: () => ({ meta: statement.run(...values) }),
            };
          }
          return { ...bind(), bind };
        },
      };
      server.middlewares.use(async (incoming, outgoing, next) => {
        if (!incoming.url.startsWith('/api/')) return next();
        // Keep this local development endpoint limited to loopback hosts.
        if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(incoming.headers.host ?? '')) {
          outgoing.writeHead(403).end();
          return;
        }
        try {
          const body = ['GET', 'HEAD'].includes(incoming.method) ? {} : { body: Readable.toWeb(incoming), duplex: 'half' };
          const request = new Request('http://' + incoming.headers.host + incoming.url, { method: incoming.method, headers: incoming.headers, ...body });
          const response = await portfolioApi(request, database);
          outgoing.writeHead(response.status, Object.fromEntries(response.headers));
          outgoing.end(await response.text());
        } catch (error) {
          console.error(error);
          outgoing.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Could not complete the request.' }));
        }
      });
    },
  }],
}));
