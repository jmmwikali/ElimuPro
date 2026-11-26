const required = (key, minimum = 1) => {
  const value = process.env[key];
  if (!value || value.length < minimum) throw new Error(`${key} must contain at least ${minimum} characters`);
  return value;
};

const nodeEnv = process.env.NODE_ENV || 'development';
const origins = (process.env.FRONTEND_URL || 'http://localhost:3000').split(',').map((s) => s.trim()).filter(Boolean);

export const env = {
  nodeEnv,
  port: Number(process.env.PORT || 5000),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret: nodeEnv === 'test' ? 'test-jwt-secret-key-at-least-32-bytes-long' : required('JWT_SECRET_KEY', 32),
  secretKey: nodeEnv === 'test' ? 'test-secret-key-not-for-production' : required('SECRET_KEY', 32),
  jwtHours: Math.max(1, Number.parseInt(process.env.JWT_ACCESS_HOURS || '12', 10)),
  corsOrigins: origins,
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  zeroqBucket: process.env.ZEROQ_STORAGE_BUCKET || 'zeroq-documents',
  zeroqMaxUploadMb: Math.max(1, Number.parseInt(process.env.ZEROQ_MAX_UPLOAD_MB || '10', 10)),
  zeroqLinkTtlSeconds: Math.max(30, Number.parseInt(process.env.ZEROQ_LINK_TTL_SECONDS || '300', 10)),
  zeroqUploadsPerMinute: Math.max(1, Number.parseInt(process.env.ZEROQ_UPLOADS_PER_MINUTE || '10', 10)),
};

if (nodeEnv !== 'test') {
  const secret = required('SECRET_KEY', 32);
  if (secret === env.jwtSecret) throw new Error('SECRET_KEY and JWT_SECRET_KEY must be different');
  if (!env.databaseUrl) throw new Error('DATABASE_URL is required');
}
