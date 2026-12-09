import crypto from 'node:crypto';
import { z } from 'zod';

export function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  req.requestId = typeof incoming === 'string' && incoming.length <= 100
    ? incoming
    : `req-${crypto.randomUUID().slice(0, 8)}`;
  res.set('x-request-id', req.requestId);
  next();
}

export function validate(schema) {
  return (req, res, next) => {
    const source = req.method === 'GET' ? req.query : req.body;
    const parsed = schema.safeParse(source);
    if (!parsed.success) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid input',
          requestId: req.requestId
        }
      });
    }
    if (req.method === 'GET') req.validQuery = parsed.data;
    else req.validBody = parsed.data;
    next();
  };
}

export function errorHandler(err, req, res, _next) {
  const status = err.status || 500;
  res.status(status).json({
    error: {
      code: err.code || (status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR'),
      message: err.expose ? err.message : (status === 500 ? 'An unexpected error occurred' : err.message),
      requestId: req.requestId
    }
  });
}

export const requestSchema = z.object({
  campId: z.string().min(1).max(80),
  item: z.enum(['medicine', 'water', 'food', 'blankets', 'fuel']),
  quantity: z.coerce.number().int().min(1).max(10000),
  urgency: z.enum(['critical', 'high', 'medium', 'low'])
});

export const scenarioSchema = z.object({
  scenario: z.enum(['NORMAL', 'HEAVY_RAIN', 'FLOOD'])
});

export const controlsSchema = z.object({
  simSpeed: z.coerce.number().min(0.5).max(5).optional(),
  paused: z.boolean().optional(),
  language: z.enum(['en', 'hi', 'te']).optional()
});

export const routeSchema = z.object({
  from: z.string().min(1).max(80),
  to: z.string().min(1).max(80)
});
