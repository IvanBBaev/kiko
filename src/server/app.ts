import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import { config } from '../config.js';
import { log } from '../log.js';
import { registerRoutes } from './routes.js';

/** Loopback hosts that are safe to bind without an API_TOKEN — the socket is not
 *  reachable off the machine, so the "auth is a no-op" dev mode can't be abused.
 *  `''` (Node's "no host" → typically loopback) is treated as local too. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1', '', undefined]);

/** True when binding `host` exposes the server beyond the local machine. */
export function isPublicBind(host: string | undefined): boolean {
  return !LOCAL_HOSTS.has(host);
}

/**
 * Fail closed: refuse to boot when the server is exposed on a non-loopback host
 * without an API_TOKEN. Without a token `requireAuth` is a no-op, so a public
 * bind would leave publish/edit/regenerate/pipeline endpoints open to anyone —
 * an unauthenticated spend/tamper door. Localhost-bound (dev) or any bind WITH a
 * token is allowed. Pure and exported so the decision is unit-testable.
 */
export function assertAuthConfig(opts: { host: string | undefined; token: string | null }): void {
  if (isPublicBind(opts.host) && !opts.token) {
    throw new Error(
      `Refusing to start: bound to a public host (${opts.host}) without API_TOKEN. ` +
        `Set API_TOKEN before exposing kiko publicly, or bind to localhost for local use.`,
    );
  }
}

export async function buildApp(options: { logger?: boolean } = {}): Promise<FastifyInstance> {
  // One root pino instance for the whole process — HTTP gets a child of it
  // (silenced in tests). Cast: fastify's logger generic specializes the
  // instance type, but downstream code only needs the base FastifyInstance.
  const loggerInstance = log.child({ module: 'http' }, options.logger === false ? { level: 'silent' } : {});
  // trustProxy lets req.ip read X-Forwarded-For so the rate limiter keys on the
  // real client behind a reverse proxy instead of collapsing everyone into the
  // proxy's single IP. Off by default (spoofable when not actually proxied).
  const app = Fastify({ loggerInstance, trustProxy: config.trustProxy }) as unknown as FastifyInstance;

  // Unified error shape: { error, statusCode }. 5xx messages are NOT echoed to
  // the client — they can carry driver/internal detail; a generic message goes
  // out while the real error is logged.
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const statusCode = err.statusCode ?? 500;
    if (statusCode >= 500) req.log.error({ err }, 'request failed');
    const body = statusCode >= 500 ? 'internal server error' : err.message || 'error';
    void reply.code(statusCode).send({ error: body, statusCode });
  });
  app.setNotFoundHandler((_req, reply) => {
    void reply.code(404).send({ error: 'not found', statusCode: 404 });
  });

  await app.register(helmet, { global: true });
  await app.register(rateLimit, { max: config.rateLimitMax, timeWindow: '1 minute' });
  await app.register(cors, { origin: config.corsOrigins });

  // OpenAPI spec generated from the route schemas — the site team's contract.
  await app.register(swagger, {
    openapi: {
      info: { title: 'kiko API', description: 'AI news digests and channel posts', version: '0.1.0' },
    },
  });

  await registerRoutes(app);

  app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  return app;
}
