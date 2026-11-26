import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
// Keep the readiness fallback test independent of a developer's local .env.
process.env.DATABASE_URL = '';
const { default: app } = await import('../api/index.js');
let server, base;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('health endpoint preserves the wrapped API response contract', async () => {
  const response = await fetch(`${base}/api/v1/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, data: { status: 'ok', service: 'ElimuPro API' } });
});

test('legacy health alias remains available', async () => {
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.status, 'ok');
});

test('readiness reports unavailable database rather than false health', async () => {
  const response = await fetch(`${base}/api/v1/health/ready`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { success: false, message: 'Database unavailable' });
});

test('unknown API routes use the standard error shape', async () => {
  const response = await fetch(`${base}/api/v1/not-a-route`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, message: 'Not found' });
});

test('migrated route groups are registered behind authentication', async () => {
  const paths = [
    '/students/me', '/teachers', '/teacher/dashboard', '/parents', '/parent/dashboard',
    '/classes', '/fees/structures', '/announcements', '/zeroq/my', '/zeroq/my/results',
    '/zeroq/my/requirements', '/zeroq/review/summary', '/billing/invoices', '/pricing',
    '/modules', '/schools/me', '/admissions/my',
  ];
  for (const path of paths) {
    const response = await fetch(`${base}/api/v1${path}`);
    assert.equal(response.status, 401, `${path} should reject anonymous callers`);
    assert.deepEqual(await response.json(), { success: false, message: 'Authentication required' });
  }
});

test('public Apex component catalog is available without a database', async () => {
  const response = await fetch(`${base}/api/v1/apex/components`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.data.enabled, false);
  assert.ok(body.data.components.some((item) => item.id === 'zeroq_admissions'));
});

test('legacy API alias protects ZeroQ review routes too', async () => {
  const response = await fetch(`${base}/api/zeroq/review/documents`);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { success: false, message: 'Authentication required' });
});
