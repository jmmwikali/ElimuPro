import { Router } from 'express';
import { query, withTransaction } from '../config/database.js';
import { ADMIN_ROLES, requireAuth } from '../middleware/authentication.js';
import { err, ok } from '../utils/responses.js';

export const platformRouter = Router();
const admin = requireAuth(...ADMIN_ROLES);
const moduleDefaults = [
  ['academics', 'Academics & Financial Management', 'Core school management: students, classes, results, fees, timetable.', true],
  ['zeroq', 'ZeroQ', 'Smart school queue management, appointments and service requests.', false],
  ['careergps', 'CareerGPS', 'Career exploration, course discovery and personalised guidance.', false],
];
const leadershipDefault = {
  name: 'Rose Seko', designation: 'Company Owner',
  acknowledgement: 'Behind every meaningful innovation is a vision worth pursuing. We proudly acknowledge Rose Seko, whose leadership and vision contribute to building a smarter, more connected and accessible education ecosystem.',
  photo_url: '/brand/rose-seko.jpg', is_visible: true,
};

platformRouter.get('/modules', requireAuth('super_admin', ...ADMIN_ROLES), async (_req, res, next) => {
  try {
    await withTransaction(async (client) => {
      for (const [code, name, description, isCore] of moduleDefaults) await client.query(`INSERT INTO platform_modules
        (code,name,description,is_core,is_active,created_at) VALUES ($1,$2,$3,$4,true,NOW()) ON CONFLICT (code) DO NOTHING`,
      [code, name, description, isCore]);
    });
    const result = await query('SELECT id,code,name,description,is_core,is_active FROM platform_modules ORDER BY is_core DESC,name');
    return ok(res, result.rows);
  } catch (error) { return next(error); }
});

platformRouter.get('/modules/school/:school_id', requireAuth('super_admin', ...ADMIN_ROLES), async (req, res, next) => {
  try {
    if (req.user.role !== 'super_admin' && Number(req.params.school_id) !== req.user.school_id) return err(res, 'Forbidden', 403);
    const result = await query('SELECT school_id,module_code,is_enabled,settings,enabled_at FROM school_modules WHERE school_id=$1', [req.params.school_id]);
    return ok(res, result.rows.map((row) => ({ ...row, settings: row.settings || {} })));
  } catch (error) { return next(error); }
});

platformRouter.put('/modules/school/:school_id/:code', requireAuth('super_admin'), async (req, res, next) => {
  try {
    const code = req.params.code;
    if (!moduleDefaults.some(([known]) => known === code)) return err(res, 'Module not found', 404);
    const enabled = Object.hasOwn(req.body || {}, 'is_enabled') ? Boolean(req.body.is_enabled) : true;
    const row = await withTransaction(async (client) => {
      const saved = await client.query(`INSERT INTO school_modules (school_id,module_code,is_enabled,settings,enabled_at,updated_at)
        VALUES ($1,$2,$3,$4,CASE WHEN $3 THEN NOW() ELSE NULL END,NOW())
        ON CONFLICT (school_id,module_code) DO UPDATE SET is_enabled=EXCLUDED.is_enabled,
          settings=CASE WHEN $5 THEN EXCLUDED.settings ELSE school_modules.settings END,
          enabled_at=CASE WHEN EXCLUDED.is_enabled AND school_modules.enabled_at IS NULL THEN NOW() ELSE school_modules.enabled_at END,
          updated_at=NOW() RETURNING school_id,module_code,is_enabled,settings,enabled_at`,
      [req.params.school_id, code, enabled, req.body?.settings ?? {}, Object.hasOwn(req.body || {}, 'settings')]);
      await client.query(`INSERT INTO audit_logs (user_id,action,entity,entity_id,details,created_at) VALUES ($1,'module.updated','school_module',NULL,$2,NOW())`,
        [req.user.id, { code, enabled }]);
      return saved.rows[0];
    });
    return ok(res, { ...row, settings: row.settings || {} });
  } catch (error) { return next(error); }
});

platformRouter.get('/modules/leadership', async (_req, res, next) => {
  try {
    const result = await query('SELECT * FROM leadership_profiles ORDER BY id LIMIT 1');
    if (result.rowCount) return ok(result.rows[0]);
    const created = await query(`INSERT INTO leadership_profiles (name,designation,acknowledgement,photo_url,is_visible,updated_at)
      VALUES ($1,$2,$3,$4,$5,NOW()) RETURNING *`, Object.values(leadershipDefault));
    return ok(created.rows[0]);
  } catch (error) { return next(error); }
});

platformRouter.put('/modules/leadership', requireAuth('super_admin'), async (req, res, next) => {
  try {
    const fields = ['name', 'designation', 'acknowledgement', 'photo_url', 'is_visible'];
    const saved = await withTransaction(async (client) => {
      const exists = await client.query('SELECT id FROM leadership_profiles ORDER BY id LIMIT 1 FOR UPDATE');
      let row;
      if (!exists.rowCount) {
        row = await client.query(`INSERT INTO leadership_profiles (name,designation,acknowledgement,photo_url,is_visible,updated_by,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,NOW()) RETURNING *`, [leadershipDefault.name, leadershipDefault.designation,
          leadershipDefault.acknowledgement, leadershipDefault.photo_url, leadershipDefault.is_visible, req.user.id]);
      } else {
        const changes = fields.filter((key) => Object.hasOwn(req.body || {}, key));
        const values = changes.map((key) => req.body[key]);
        const sets = changes.map((key, i) => `${key}=$${i + 1}`);
        sets.push(`updated_by=$${values.length + 1}`, 'updated_at=NOW()');
        row = await client.query(`UPDATE leadership_profiles SET ${sets.join(',')} WHERE id=$${values.length + 2} RETURNING *`,
          [...values, req.user.id, exists.rows[0].id]);
      }
      await client.query(`INSERT INTO audit_logs (user_id,action,entity,entity_id,created_at) VALUES ($1,'leadership.updated','leadership_profile',$2,NOW())`,
        [req.user.id, row.rows[0].id]);
      return row.rows[0];
    });
    return ok(res, saved);
  } catch (error) { return next(error); }
});

platformRouter.get('/modules/careergps/paths', requireAuth(...ADMIN_ROLES, 'teacher', 'class_teacher', 'student', 'parent', 'super_admin'), async (req, res, next) => {
  try {
    const sid = Number(req.query.school_id) || req.user.school_id;
    if (req.user.role !== 'super_admin' && sid !== req.user.school_id) return err(res, 'Forbidden', 403);
    const result = await query('SELECT title,description,category,related_subjects,is_active FROM career_paths WHERE school_id=$1 AND is_active=true ORDER BY title', [sid]);
    return ok(res, result.rows.map((row) => ({ ...row, related_subjects: row.related_subjects || [] })));
  } catch (error) { return next(error); }
});

platformRouter.post('/modules/careergps/paths', requireAuth('super_admin', ...ADMIN_ROLES), async (req, res, next) => {
  try {
    const d = req.body || {}, sid = Number(d.school_id) || req.user.school_id;
    if (req.user.role !== 'super_admin' && sid !== req.user.school_id) return err(res, 'Forbidden', 403);
    const title = typeof d.title === 'string' ? d.title.trim() : '';
    if (!title) return err(res, 'Title is required', 422);
    const row = await withTransaction(async (client) => {
      const created = await client.query(`INSERT INTO career_paths (school_id,title,description,category,related_subjects,is_active,created_at)
        VALUES ($1,$2,$3,$4,$5,true,NOW()) RETURNING title,description,category,related_subjects,is_active`,
      [sid, title, d.description || null, d.category || null, JSON.stringify(d.related_subjects || [])]);
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,details,created_at) VALUES ($1,$2,'careergps.path.created','career_path',$3,NOW())`,
        [sid, req.user.id, { title }]);
      return created.rows[0];
    });
    return ok(res, { ...row, related_subjects: row.related_subjects || [] }, 201);
  } catch (error) { return next(error); }
});

platformRouter.get('/modules/careergps/student/:student_id', requireAuth('student', 'parent', ...ADMIN_ROLES, 'teacher', 'class_teacher', 'super_admin'), async (req, res, next) => {
  try {
    const student = await query('SELECT id,user_id,school_id,class_id FROM students WHERE id=$1', [req.params.student_id]);
    const target = student.rows[0];
    if (!target) return err(res, 'Student not found', 404);
    if (req.user.role === 'student' && target.user_id !== req.user.id) return err(res, 'Student not found', 404);
    if (req.user.role === 'parent') {
      const linked = await query('SELECT 1 FROM guardians WHERE student_id=$1 AND user_id=$2', [target.id, req.user.id]);
      if (!linked.rowCount) return err(res, 'Student not found', 404);
    }
    if (req.user.role !== 'super_admin' && req.user.role !== 'student' && req.user.role !== 'parent'
      && target.school_id !== req.user.school_id) return err(res, 'Student not found', 404);
    if (['teacher', 'class_teacher'].includes(req.user.role)) {
      const assigned = await query('SELECT 1 FROM teacher_assignments WHERE teacher_id=$1 AND class_id=$2 AND school_id=$3',
        [req.user.id, target.class_id, req.user.school_id]);
      if (!assigned.rowCount) return err(res, 'Student not found', 404);
    }
    const result = await query(`SELECT i.id,i.career_path_id,i.interest_level,i.notes,i.updated_at,
      p.title,p.description,p.category,p.related_subjects,p.is_active FROM student_career_interests i
      JOIN career_paths p ON p.id=i.career_path_id WHERE i.student_id=$1`, [req.params.student_id]);
    return ok(res, result.rows.map((r) => ({ id: r.id, career_path_id: r.career_path_id,
      career_path: { id: r.career_path_id, title: r.title, description: r.description, category: r.category,
        related_subjects: r.related_subjects || [], is_active: r.is_active }, interest_level: r.interest_level,
      notes: r.notes, updated_at: r.updated_at })));
  } catch (error) { return next(error); }
});

platformRouter.post('/modules/careergps/interest', requireAuth('student', ...ADMIN_ROLES), async (req, res, next) => {
  try {
    const studentId = Number(req.body?.student_id), pathId = Number(req.body?.career_path_id);
    if (!studentId || !pathId) return err(res, 'student_id and career_path_id required', 422);
    const row = await withTransaction(async (client) => {
      const student = await client.query(`SELECT id,user_id,school_id FROM students WHERE id=$1 AND school_id=$2`, [studentId, req.user.school_id]);
      if (!student.rowCount || (req.user.role === 'student' && student.rows[0].user_id !== req.user.id)) return null;
      const path = await client.query('SELECT 1 FROM career_paths WHERE id=$1 AND school_id=$2', [pathId, req.user.school_id]);
      if (!path.rowCount) return null;
      const existing = await client.query('SELECT id FROM student_career_interests WHERE school_id=$1 AND student_id=$2 AND career_path_id=$3 FOR UPDATE',
        [req.user.school_id, studentId, pathId]);
      const saved = existing.rowCount
        ? await client.query(`UPDATE student_career_interests SET interest_level=$1,notes=$2,updated_at=NOW() WHERE id=$3
            RETURNING id,career_path_id,interest_level,notes,updated_at`, [req.body.interest_level ?? 3, req.body.notes || null, existing.rows[0].id])
        : await client.query(`INSERT INTO student_career_interests (school_id,student_id,career_path_id,interest_level,notes,created_at,updated_at)
            VALUES ($1,$2,$3,$4,$5,NOW(),NOW()) RETURNING id,career_path_id,interest_level,notes,updated_at`,
          [req.user.school_id, studentId, pathId, req.body.interest_level ?? 3, req.body.notes || null]);
      const detail = await client.query('SELECT id,title,description,category,related_subjects,is_active FROM career_paths WHERE id=$1', [pathId]);
      return { ...saved.rows[0], career_path: { ...detail.rows[0], related_subjects: detail.rows[0].related_subjects || [] } };
    });
    if (!row) return err(res, 'Student or career path not found', 404);
    return ok(res, row);
  } catch (error) { return next(error); }
});
