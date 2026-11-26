import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { query, withTransaction } from '../config/database.js';
import { ADMIN_ROLES, issueToken, requireAuth, userJson } from '../middleware/authentication.js';
import { err, ok } from '../utils/responses.js';

export const authRouter = Router();
const clean = (value) => typeof value === 'string' ? value.trim() : '';
const emailValid = (value) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) && value.length <= 255;
const normalizePhone = (value) => {
  if (typeof value !== 'string') return null;
  let digits = value.replace(/[\s\-()]/g, '').replace(/^\+/, '');
  if (/^0[17]\d{8}$/.test(digits)) digits = `254${digits.slice(1)}`;
  return /^254[17]\d{8}$/.test(digits) ? `+${digits}` : null;
};
const passwordProblem = (value) => typeof value !== 'string' || value.length < 8
  ? 'Password must be at least 8 characters'
  : !/[A-Za-z]/.test(value) || !/\d/.test(value) ? 'Password must contain both letters and numbers' : null;

authRouter.post('/auth/register', async (req, res, next) => {
  try {
    const d = req.body || {};
    const first = clean(d.first_name), last = clean(d.last_name), email = clean(d.email).toLowerCase();
    const phone = normalizePhone(d.phone), errors = {};
    if (!first) errors.first_name = 'First name is required';
    if (!last) errors.last_name = 'Last name is required';
    if (!emailValid(email)) errors.email = 'Enter a valid email address';
    if (!phone) errors.phone = 'Enter a valid Kenyan phone number, e.g. 0712 345 678';
    const passwordIssue = passwordProblem(d.password);
    if (passwordIssue) errors.password = passwordIssue;
    const schoolId = Number.isInteger(d.school_id) ? d.school_id : 0;
    const schoolResult = schoolId ? await query('SELECT id, is_active, admissions_open FROM schools WHERE id = $1', [schoolId]) : { rows: [] };
    const school = schoolResult.rows[0];
    if (!school || !school.is_active) errors.school_id = 'Select a school';
    else if (!school.admissions_open) errors.school_id = 'This school is not accepting applications right now';
    if (Object.keys(errors).length) return err(res, 'Please fix the highlighted fields', 422, errors);
    const dupe = await query('SELECT 1 FROM users WHERE email = $1', [email]);
    if (dupe.rowCount) return err(res, 'An account with this email already exists', 409, { email: 'Email already registered' });

    const data = await withTransaction(async (client) => {
      const hash = await bcrypt.hash(d.password, 12);
      const inserted = await client.query(`INSERT INTO users (school_id,email,phone,password_hash,first_name,middle_name,last_name,role,is_active,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'student',true,NOW()) RETURNING id`,
      [school.id, email, phone, hash, first, clean(d.middle_name) || null, last]);
      const userId = inserted.rows[0].id;
      await client.query(`INSERT INTO student_applications (school_id,applicant_user_id,status,created_at,updated_at)
        VALUES ($1,$2,'draft',NOW(),NOW())`, [school.id, userId]);
      const row = await client.query(`SELECT u.*, s.name AS school_name, s.slug AS school_slug, s.school_type, s.county,
          s.motto, s.logo_url, s.primary_color, s.admissions_open FROM users u JOIN schools s ON s.id=u.school_id WHERE u.id=$1`, [userId]);
      return row.rows[0];
    });
    return ok(res, { token: issueToken(data.id), user: userJson(data) }, 201, 'Account created');
  } catch (error) { return next(error); }
});

authRouter.post('/auth/login', async (req, res, next) => {
  try {
    const email = clean(req.body?.email).toLowerCase();
    const result = await query(`SELECT u.*, s.is_active AS school_active, s.name AS school_name, s.slug AS school_slug,
      s.school_type, s.county, s.motto, s.logo_url, s.primary_color, s.admissions_open
      FROM users u LEFT JOIN schools s ON s.id=u.school_id WHERE u.email=$1`, [email]);
    const user = result.rows[0];
    if (!user || typeof req.body?.password !== 'string' || !await bcrypt.compare(req.body.password, user.password_hash))
      return err(res, 'Invalid email or password', 401);
    if (!user.is_active) return err(res, 'This account has been deactivated', 403);
    if (user.school_id && !user.school_active) return err(res, 'This school account is deactivated', 403);
    await query('UPDATE users SET last_login=NOW() WHERE id=$1', [user.id]);
    return ok(res, { token: issueToken(user.id), user: userJson(user) });
  } catch (error) { return next(error); }
});

authRouter.get('/auth/me', requireAuth(), async (req, res, next) => {
  try {
    const user = userJson(req.user);
    if (req.user.role === 'student') {
      const [student, application] = await Promise.all([
        query('SELECT id FROM students WHERE user_id=$1', [req.user.id]),
        query('SELECT status FROM student_applications WHERE applicant_user_id=$1', [req.user.id]),
      ]);
      user.is_enrolled = Boolean(student.rowCount);
      user.application_status = application.rows[0]?.status || null;
    }
    return ok(res, user);
  } catch (error) { return next(error); }
});

authRouter.post('/auth/change-password', requireAuth(), async (req, res, next) => {
  try {
    const current = await query('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
    if (!await bcrypt.compare(req.body?.current_password || '', current.rows[0].password_hash))
      return err(res, 'Current password is incorrect', 422, { current_password: 'Incorrect password' });
    const issue = passwordProblem(req.body?.new_password);
    if (issue) return err(res, issue, 422, { new_password: issue });
    await query('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(req.body.new_password, 12), req.user.id]);
    return ok(res, null, 200, 'Password updated');
  } catch (error) { return next(error); }
});
