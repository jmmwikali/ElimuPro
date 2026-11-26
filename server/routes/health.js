import { Router } from 'express';
import { query } from '../config/database.js';
import { err, ok } from '../utils/responses.js';

export const healthRouter = Router();
const health = (_req, res) => ok(res, { status: 'ok', service: 'ElimuPro API' });
healthRouter.get('/health', health);
healthRouter.get('/health/ready', async (_req, res) => {
  try { await query('SELECT 1'); return health(_req, res); }
  catch { return err(res, 'Database unavailable', 503); }
});
