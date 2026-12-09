import express from 'express';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { requestContext, logger } from './utils/logger.js';
import { env } from './config/env.js';
import { createRepository } from './db/repo.js';
import { WeatherService } from './services/weatherService.js';
import { GeminiClient } from './services/geminiClient.js';
import { SwarmOrchestrator } from './agents/orchestrator.js';
import { requestId, validate, errorHandler, requestSchema, scenarioSchema, controlsSchema, routeSchema } from './middleware/validation.js';

let vercelAppPromise;

export default async function vercelHandler(req, res) {
  vercelAppPromise ||= createApp({
    forceMemory: !env.googleCloudProject,
    disableBackgroundLoops: true
  });
  const app = await vercelAppPromise;
  return app(req, res);
}

export async function createApp({ forceMemory = false, disableBackgroundLoops = env.disableBackgroundLoops } = {}) {
  const repo = await createRepository({ forceMemory });
  const weatherService = new WeatherService({ disableLive: process.env.DISABLE_LIVE_WEATHER === 'true' });
  const gemini = new GeminiClient();
  const swarm = new SwarmOrchestrator({ repo, weatherService, gemini, disableBackgroundLoops });
  if (disableBackgroundLoops) {
    process.env.DISABLE_BACKGROUND_LOOPS = 'true';
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(requestId);
  app.use((req, _res, next) => {
    requestContext.run({ requestId: req.requestId }, next);
  });

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https://tile.openstreetmap.org'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:']
      }
    },
    crossOriginResourcePolicy: { policy: 'same-origin' }
  }));

  app.use(express.json({ limit: '32kb' }));
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
  const postLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });

  const sseClients = new Set();
  const heartbeat = setInterval(() => {
    for (const res of sseClients) res.write(`event: heartbeat\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);
  }, 15_000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  for (const eventName of [
    'agent:log', 'weather:updated', 'weather:hazard_changed', 'alert:created',
    'order:updated', 'vehicle:updated', 'camp:updated', 'report:created', 'simulation:updated', 'world:reset'
  ]) {
    swarm.on(eventName, (payload) => {
      for (const res of sseClients) {
        res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
      }
    });
  }

  app.use(express.static(path.resolve(process.cwd(), 'public'), { extensions: ['html'], maxAge: env.nodeEnv === 'production' ? '1h' : 0 }));
  app.get('/', (_req, res) => res.sendFile(path.resolve(process.cwd(), 'public', 'index.html')));

  app.get('/healthz', (_req, res) => res.json({ status: 'ok', timestamp: new Date().toISOString() }));
  app.get('/readyz', (_req, res) => res.json({ status: 'ready', database: repo.mode, gemini: gemini.isConfigured }));

  app.get('/api/state', async (_req, res, next) => {
    try {
      const [nodes, edges, suppliers, vehicles, camps, orders, alerts, sim, logs] = await Promise.all([
        repo.getAll('nodes'), repo.getAll('edges'), repo.getAll('suppliers'), repo.getAll('vehicles'),
        repo.getAll('camps'), repo.getAll('orders'), repo.getAlerts(20), repo.getSimulationState(), repo.getAgentLogs(40)
      ]);
      res.json({ nodes, edges, suppliers, vehicles, camps, orders, alerts, simulation: sim, agentLog: logs, agentStatuses: swarm.getAgentStatuses() });
    } catch (err) { next(err); }
  });

  app.get('/api/weather', async (_req, res, next) => {
    try {
      const nodes = await repo.getAll('nodes');
      const data = await swarm.weatherAgent.evaluateWeather({ reason: 'api-request', emitAlerts: false });
      res.json({ scenario: data.scenario, nodes: data.nodes, edges: data.edges, requestedNodes: nodes.length });
    } catch (err) { next(err); }
  });

  app.get('/api/requests', async (_req, res, next) => {
    try { res.json(await repo.getAll('orders')); } catch (err) { next(err); }
  });

  app.post('/api/requests', postLimiter, validate(requestSchema), async (req, res, next) => {
    try {
      const key = req.get('idempotency-key') || '';
      const idempotencyKey = key.slice(0, 100);
      if (idempotencyKey) {
        const existing = await repo.getAll('orders');
        const found = existing.find((o) => o.idempotencyKey === idempotencyKey);
        if (found) return res.status(200).json(found);
      }
      const result = await swarm.dispatcherAgent.createAndDispatchOrder(req.validBody);
      if (idempotencyKey) {
        result.order.idempotencyKey = idempotencyKey;
        await repo.upsert('orders', result.order);
      }
      res.status(201).json(result);
    } catch (err) { next(err); }
  });

  app.get('/api/orders', async (_req, res, next) => {
    try { res.json(await repo.getAll('orders')); } catch (err) { next(err); }
  });

  app.get('/api/orders/:id', async (req, res, next) => {
    try {
      const order = await repo.getById('orders', req.params.id);
      if (!order) {
        const err = new Error('Order not found'); err.status = 404; err.code = 'NOT_FOUND'; err.expose = true; throw err;
      }
      res.json(order);
    } catch (err) { next(err); }
  });

  app.get('/api/vehicles', async (_req, res, next) => {
    try { res.json(await repo.getAll('vehicles')); } catch (err) { next(err); }
  });

  app.get('/api/suppliers', async (_req, res, next) => {
    try { res.json(await repo.getAll('suppliers')); } catch (err) { next(err); }
  });

  app.get('/api/routes', validate(routeSchema), async (req, res, next) => {
    try {
      const [nodes, edges] = await Promise.all([repo.getAll('nodes'), repo.getAll('edges')]);
      const plan = await swarm.routePlanner.planRoutes({
        fromNodeId: req.validQuery.from,
        toNodeId: req.validQuery.to,
        nodes,
        edges,
        vehicleType: 'truck'
      });
      res.json(plan);
    } catch (err) { next(err); }
  });

  app.post('/api/scenario', postLimiter, validate(scenarioSchema), async (req, res, next) => {
    try { res.json(await swarm.setScenario(req.validBody.scenario)); } catch (err) { next(err); }
  });

  app.post('/api/controls', postLimiter, validate(controlsSchema), async (req, res, next) => {
    try { res.json(await swarm.updateSimulationControls(req.validBody)); } catch (err) { next(err); }
  });

  app.post('/api/demo', postLimiter, async (_req, res, next) => {
    try { res.status(202).json(await swarm.startDemo60s()); } catch (err) { next(err); }
  });

  app.get('/api/report', async (req, res, next) => {
    try {
      const lang = ['en', 'hi', 'te'].includes(req.query.language) ? req.query.language : 'en';
      const report = await swarm.commanderAgent.generateSituationReport({ language: lang, reason: 'manual' });
      res.json(report);
    } catch (err) { next(err); }
  });

  app.get('/api/agent-log', async (req, res, next) => {
    try {
      const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit || '80', 10)));
      res.json(await repo.getAgentLogs(limit, req.query.orderId || null));
    } catch (err) { next(err); }
  });

  app.get('/api/events', (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();
    res.write(`event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
  });

  app.post('/api/admin/reset', postLimiter, async (req, res, next) => {
    try {
      if (!env.adminApiKey || req.get('x-admin-token') !== env.adminApiKey) {
        const err = new Error('Admin reset is forbidden'); err.status = 403; err.code = 'FORBIDDEN'; err.expose = true; throw err;
      }
      res.json(await swarm.resetWorld());
    } catch (err) { next(err); }
  });

  app.use(errorHandler);

  app.locals.repo = repo;
  app.locals.swarm = swarm;

  await swarm.start();
  app.once('close', () => { clearInterval(heartbeat); });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await createApp();
  const server = app.listen(env.port, '0.0.0.0', () => {
    logger.info('Relief Swarm listening', { port: env.port, model: env.geminiModel });
  });
  const shutdown = (signal) => {
    logger.info('Graceful shutdown started', { signal });
    app.locals.swarm.stop();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
