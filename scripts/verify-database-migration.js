import pg from 'pg';

const { Client } = pg;
const sourceUrl = process.env.SOURCE_DATABASE_URL;
const destinationUrl = process.env.DATABASE_URL;
if (!sourceUrl || !destinationUrl) {
  console.error('Set SOURCE_DATABASE_URL and DATABASE_URL in the environment. Values are never printed.');
  process.exit(2);
}

const tables = [
  'schools', 'users', 'academic_years', 'terms', 'audit_logs', 'classes', 'streams', 'subjects', 'grade_bands',
  'exams', 'exam_results', 'timetable_entries', 'teacher_assignments', 'students', 'guardians',
  'student_applications', 'application_documents', 'fee_structures', 'student_fees', 'payments', 'announcements',
  'zeroq_passes', 'zeroq_scans', 'price_components', 'price_tiers', 'invoices', 'payment_attempts',
  'assessment_results', 'assessment_result_events', 'document_events', 'document_requirements', 'notifications',
  'platform_modules', 'school_modules', 'leadership_profiles', 'career_paths', 'student_career_interests',
];

const source = new Client({ connectionString: sourceUrl, ssl: /supabase\.(co|com)/i.test(sourceUrl) ? { rejectUnauthorized: true } : undefined });
const destination = new Client({ connectionString: destinationUrl, ssl: /supabase\.(co|com)/i.test(destinationUrl) ? { rejectUnauthorized: true } : undefined });

try {
  await Promise.all([source.connect(), destination.connect()]);
  let failed = false;
  const report = [];
  for (const table of tables) {
    const [oldCount, newCount] = await Promise.all([
      source.query('SELECT COUNT(*)::bigint AS count FROM public.' + `"${table}"`),
      destination.query('SELECT COUNT(*)::bigint AS count FROM public.' + `"${table}"`),
    ]);
    const sourceRows = Number(oldCount.rows[0].count);
    const destinationRows = Number(newCount.rows[0].count);
    const match = sourceRows === destinationRows;
    failed ||= !match;
    report.push({ table, sourceRows, destinationRows, match });
  }
  const [sourceColumns, destinationColumns] = await Promise.all([
    source.query(`SELECT table_name,column_name,ordinal_position,data_type,is_nullable FROM information_schema.columns
      WHERE table_schema='public' AND table_name=ANY($1::text[]) ORDER BY table_name,ordinal_position`, [tables]),
    destination.query(`SELECT table_name,column_name,ordinal_position,data_type,is_nullable FROM information_schema.columns
      WHERE table_schema='public' AND table_name=ANY($1::text[]) ORDER BY table_name,ordinal_position`, [tables]),
  ]);
  const simplify = (rows) => rows.map(({ table_name, column_name, ordinal_position, data_type, is_nullable }) =>
    [table_name, column_name, ordinal_position, data_type, is_nullable]);
  const schemaMatch = JSON.stringify(simplify(sourceColumns.rows)) === JSON.stringify(simplify(destinationColumns.rows));
  console.log(JSON.stringify({ schemaMatch, rowCounts: report, complete: schemaMatch && !failed }, null, 2));
  if (!schemaMatch || failed) process.exitCode = 1;
} catch (error) {
  console.error(`Verification failed (${error.code || error.name}). Check connectivity and that the schema is installed.`);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([source.end(), destination.end()]);
}
