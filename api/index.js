import express from 'express';
import cors from 'cors';
import { env } from '../server/config/env.js';
import { healthRouter } from '../server/routes/health.js';
import { authRouter } from '../server/routes/auth.js';
import { schoolsRouter } from '../server/routes/schools.js';
import { admissionsRouter } from '../server/routes/admissions.js';
import { announcementsRouter } from '../server/routes/announcements.js';
import { platformRouter } from '../server/routes/platform.js';
import { pricingRouter } from '../server/routes/pricing.js';
import { academicsRouter } from '../server/routes/academics.js';
import { financeRouter } from '../server/routes/finance.js';
import { studentsRouter } from '../server/routes/students.js';
import { teachersRouter } from '../server/routes/teachers.js';
import { parentsRouter } from '../server/routes/parents.js';
import { zeroqRouter } from '../server/routes/zeroq.js';
import { zeroqDocumentsRouter } from '../server/routes/zeroqDocuments.js';
import { apexRouter } from '../server/routes/apex.js';
import { zeroqResultsRouter } from '../server/routes/zeroqResults.js';
import { billingRouter } from '../server/routes/billing.js';
import { errorHandler, notFound } from '../server/middleware/errors.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(cors({ origin: env.corsOrigins, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Cyzora-Signature'] }));
app.use(express.json({ limit: '1mb', verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));

// Mount the longer prefix first because /api/v1 is also nested under /api.
for (const prefix of ['/api/v1', '/api']) {
  app.use(prefix, healthRouter);
  app.use(prefix, authRouter);
  app.use(prefix, schoolsRouter);
  app.use(prefix, admissionsRouter);
  app.use(prefix, announcementsRouter);
  app.use(prefix, platformRouter);
  app.use(prefix, pricingRouter);
  app.use(prefix, academicsRouter);
  app.use(prefix, financeRouter);
  app.use(prefix, studentsRouter);
  app.use(prefix, teachersRouter);
  app.use(prefix, parentsRouter);
  app.use(prefix, zeroqRouter);
  app.use(prefix, zeroqDocumentsRouter);
  app.use(prefix, apexRouter);
  app.use(prefix, zeroqResultsRouter);
  app.use(prefix, billingRouter);
}

app.use(notFound);
app.use(errorHandler);

export default app;
