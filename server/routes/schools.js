import { Router } from 'express';
import { query, withTransaction } from '../config/database.js';
import { ADMIN_ROLES, requireAuth } from '../middleware/authentication.js';
import { err, ok } from '../utils/responses.js';

export const schoolsRouter = Router();
const adminRoles = [...ADMIN_ROLES, 'bursar'];
const publicSchool = (s) => ({ id: s.id, name: s.name, slug: s.slug, school_type: s.school_type, county: s.county,
  motto: s.motto, logo_url: s.logo_url, primary_color: s.primary_color, admissions_open: s.admissions_open });
const schoolJson = (s, isPublic = false) => isPublic ? publicSchool(s) : ({ ...publicSchool(s), address: s.address,
  phone: s.phone, email: s.email, website: s.website, is_active: s.is_active, is_demo: s.is_demo });
const clean = (v) => typeof v === 'string' ? v.trim() : v;
const emailValid = (v) => typeof v === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) && v.length <= 255;
const passwordProblem = (v) => typeof v !== 'string' || v.length < 8 ? 'Password must be at least 8 characters'
  : !/[A-Za-z]/.test(v) || !/\d/.test(v) ? 'Password must contain both letters and numbers' : null;

schoolsRouter.get('/schools/public', async (_req, res, next) => {
  try {
    const result = await query('SELECT * FROM schools WHERE is_active=true AND admissions_open=true ORDER BY name');
    return ok(res, result.rows.map((s) => schoolJson(s, true)));
  } catch (error) { return next(error); }
});

schoolsRouter.get('/schools/me', requireAuth(...ADMIN_ROLES, 'bursar', 'teacher', 'class_teacher', 'student', 'parent'), async (req, res, next) => {
  try {
    const result = await query('SELECT * FROM schools WHERE id=$1', [req.user.school_id]);
    return ok(res, schoolJson(result.rows[0], !ADMIN_ROLES.includes(req.user.role)));
  } catch (error) { return next(error); }
});

schoolsRouter.put('/schools/me', requireAuth(...ADMIN_ROLES), async (req, res, next) => {
  try {
    const fields = ['name', 'motto', 'address', 'phone', 'email', 'website', 'county', 'school_type', 'primary_color', 'logo_url', 'admissions_open'];
    const updates = fields.filter((k) => Object.hasOwn(req.body || {}, k));
    const values = updates.map((k) => typeof req.body[k] === 'string' ? clean(req.body[k]) : req.body[k]);
    if (updates.includes('name') && !clean(req.body.name)) return err(res, 'School name is required', 422, { name: 'Required' });
    if (!updates.length) {
      const current = await query('SELECT * FROM schools WHERE id=$1', [req.user.school_id]);
      if (!current.rowCount) return err(res, 'Not found', 404);
      return ok(res, schoolJson(current.rows[0]));
    }
    const sets = updates.map((key, i) => `${key}=$${i + 1}`).join(',');
    const school = await withTransaction(async (client) => {
      const updated = await client.query(`UPDATE schools SET ${sets} WHERE id=$${updates.length + 1} RETURNING *`, [...values, req.user.school_id]);
      if (!updated.rowCount) return null;
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,entity_id,created_at) VALUES ($1,$2,'school.updated','school',$3,NOW())`,
        [req.user.school_id, req.user.id, req.user.school_id]);
      return updated.rows[0];
    });
    if (!school) return err(res, 'Not found', 404);
    return ok(res, schoolJson(school));
  } catch (error) { return next(error); }
});

schoolsRouter.get('/schools', requireAuth('super_admin'), async (_req, res, next) => {
  try {
    const result = await query(`SELECT s.*,COUNT(st.id)::int AS student_count FROM schools s LEFT JOIN students st ON st.school_id=s.id
      GROUP BY s.id ORDER BY s.name`);
    return ok(res, result.rows.map((s) => ({ ...schoolJson(s), student_count: s.student_count })));
  } catch (error) { return next(error); }
});

schoolsRouter.post('/schools', requireAuth('super_admin'), async (req, res, next) => {
  try {
    const d = req.body || {}, name = clean(d.name), slug = (clean(d.slug) || '').toLowerCase();
    const email = (clean(d.admin_email) || '').toLowerCase(), errors = {};
    if (!name) errors.name = 'Required';
    if (!slug || !/^[a-z0-9-]+$/.test(slug)) errors.slug = 'Use letters, numbers and hyphens';
    if (!emailValid(email)) errors.admin_email = 'Valid email required';
    const passwordIssue = passwordProblem(d.admin_password);
    if (passwordIssue) errors.admin_password = passwordIssue;
    if (Object.keys(errors).length) return err(res, 'Please fix the highlighted fields', 422, errors);
    const conflict = await query('SELECT 1 FROM schools WHERE slug=$1 UNION ALL SELECT 1 FROM users WHERE email=$2 LIMIT 1', [slug, email]);
    if (conflict.rowCount) return err(res, 'School slug or admin email already exists', 409);
    const inserted = await withTransaction(async (client) => {
      const school = await client.query(`INSERT INTO schools (name,slug,county,school_type,primary_color,admission_prefix,
        admissions_open,is_active,is_demo,created_at) VALUES ($1,$2,$3,$4,'#14213D','',true,true,false,NOW()) RETURNING *`,
        [name, slug, clean(d.county) || null, d.school_type || 'primary']);
      const bcrypt = await import('bcryptjs');
      const passwordHash = await bcrypt.default.hash(d.admin_password, 12);
      await client.query(`INSERT INTO users (school_id,email,password_hash,first_name,last_name,role,is_active,created_at)
        VALUES ($1,$2,$3,$4,$5,'school_admin',true,NOW())`,
      [school.rows[0].id, email, passwordHash, clean(d.admin_first_name) || 'School', clean(d.admin_last_name) || 'Admin']);
      await client.query(`INSERT INTO audit_logs (user_id,action,entity,entity_id,created_at) VALUES ($1,'school.created','school',$2,NOW())`,
        [req.user.id, school.rows[0].id]);
      return school.rows[0];
    });
    return ok(res, schoolJson(inserted), 201);
  } catch (error) { return next(error); }
});

schoolsRouter.patch('/schools/:school_id/status', requireAuth('super_admin'), async (req, res, next) => {
  try {
    const school = await withTransaction(async (client) => {
      const result = await client.query('UPDATE schools SET is_active=$1 WHERE id=$2 RETURNING *', [Boolean(req.body?.is_active), req.params.school_id]);
      if (!result.rowCount) return null;
      await client.query(`INSERT INTO audit_logs (user_id,action,entity,entity_id,details,created_at) VALUES ($1,'school.status','school',$2,$3,NOW())`,
        [req.user.id, req.params.school_id, { is_active: Boolean(req.body?.is_active) }]);
      return result.rows[0];
    });
    if (!school) return err(res, 'School not found', 404);
    return ok(res, schoolJson(school));
  } catch (error) { return next(error); }
});

schoolsRouter.get('/schools/overview', requireAuth(...adminRoles), async (req, res, next) => {
  try {
    const [termResult, studentResult, appsResult, schoolResult] = await Promise.all([
      query(`SELECT t.*,ay.name AS year FROM terms t JOIN academic_years ay ON ay.id=t.academic_year_id
        WHERE t.school_id=$1 AND t.is_current=true LIMIT 1`, [req.user.school_id]),
      query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE status='active')::int AS active FROM students WHERE school_id=$1`, [req.user.school_id]),
      query(`SELECT COUNT(*) FILTER (WHERE status='submitted')::int AS new_count,
        COUNT(*) FILTER (WHERE status IN ('submitted','under_review','changes_required'))::int AS pending
        FROM student_applications WHERE school_id=$1 AND status <> 'draft'`, [req.user.school_id]),
      query('SELECT * FROM schools WHERE id=$1', [req.user.school_id]),
    ]);
    const term = termResult.rows[0];
    let due = 0, paid = 0;
    if (term) {
      const [d, p] = await Promise.all([
        query('SELECT COALESCE(SUM(amount_due),0)::numeric AS total FROM student_fees WHERE school_id=$1 AND term_id=$2', [req.user.school_id, term.id]),
        query(`SELECT COALESCE(SUM(amount),0)::numeric AS total FROM payments WHERE school_id=$1 AND term_id=$2 AND status='confirmed'`, [req.user.school_id, term.id]),
      ]);
      due = Number(d.rows[0].total); paid = Number(p.rows[0].total);
    }
    const termJson = term ? { id: term.id, name: term.name, start_date: term.start_date, end_date: term.end_date,
      is_current: term.is_current, year: term.year } : null;
    return ok(res, { school: schoolJson(schoolResult.rows[0]), is_demo: schoolResult.rows[0].is_demo, current_term: termJson,
      total_students: studentResult.rows[0].total, active_students: studentResult.rows[0].active,
      new_applications: appsResult.rows[0].new_count, pending_applications: appsResult.rows[0].pending,
      fees_expected: due, fees_collected: paid, fees_outstanding: due - paid });
  } catch (error) { return next(error); }
});
