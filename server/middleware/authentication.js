import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { query } from '../config/database.js';
import { err } from '../utils/responses.js';

export const ADMIN_ROLES = ['school_admin', 'principal', 'deputy_principal'];
export const TEACHER_ROLES = ['teacher', 'class_teacher'];

export function issueToken(userId) {
  return jwt.sign({}, env.jwtSecret, { subject: String(userId), expiresIn: `${env.jwtHours}h` });
}

export function optionalAuth(req, _res, next) {
  const header = req.get('authorization') || '';
  if (!header.startsWith('Bearer ')) return next();
  try {
    const payload = jwt.verify(header.slice(7), env.jwtSecret);
    req.authUserId = Number.parseInt(payload.sub, 10);
  } catch { /* Apex is public; invalid optional credentials are anonymous. */ }
  return next();
}

export function requireAuth(...roles) {
  return async (req, res, next) => {
    try {
      const header = req.get('authorization') || '';
      if (!header.startsWith('Bearer ')) return err(res, 'Authentication required', 401);
      let payload;
      try { payload = jwt.verify(header.slice(7), env.jwtSecret); }
      catch (error) {
        if (error.name === 'TokenExpiredError') return err(res, 'Session expired, please log in again', 401);
        return err(res, 'Invalid token', 401);
      }
      const subjectId = Number(payload.sub);
      if (!Number.isSafeInteger(subjectId) || subjectId < 1) return err(res, 'Invalid token', 401);
      const result = await query(`SELECT u.id, u.school_id, u.email, u.phone, u.first_name, u.middle_name,
          u.last_name, u.role, u.is_active, s.is_active AS school_active, s.name AS school_name,
          s.slug AS school_slug, s.school_type, s.county, s.motto, s.logo_url, s.primary_color, s.admissions_open,
          s.address AS school_address, s.phone AS school_phone, s.email AS school_email, s.website AS school_website,
          s.is_demo
        FROM users u LEFT JOIN schools s ON s.id = u.school_id WHERE u.id = $1`, [subjectId]);
      const user = result.rows[0];
      if (!user || !user.is_active) return err(res, 'Account is inactive or no longer exists', 401);
      if (user.school_id && !user.school_active) return err(res, 'This school account is deactivated', 403);
      if (roles.length && !roles.includes(user.role)) return err(res, 'You do not have permission to do this', 403);
      req.user = user;
      return next();
    } catch (error) { return next(error); }
  };
}

export function userJson(user) {
  const school = user.school_id ? { id: user.school_id, name: user.school_name, slug: user.school_slug,
    school_type: user.school_type, county: user.county, motto: user.motto, logo_url: user.logo_url,
    primary_color: user.primary_color, admissions_open: user.admissions_open } : null;
  return { id: user.id, email: user.email, phone: user.phone, first_name: user.first_name,
    last_name: user.last_name, full_name: [user.first_name, user.middle_name, user.last_name].filter(Boolean).join(' '),
    role: user.role, school_id: user.school_id, school };
}
