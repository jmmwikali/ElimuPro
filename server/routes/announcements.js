import { Router } from 'express';
import { query, withTransaction } from '../config/database.js';
import { ADMIN_ROLES, requireAuth } from '../middleware/authentication.js';
import { err, ok } from '../utils/responses.js';

export const announcementsRouter = Router();

announcementsRouter.get('/announcements', requireAuth(...ADMIN_ROLES, 'teacher', 'class_teacher', 'bursar', 'student'), async (req, res, next) => {
  try {
    const values = [req.user.school_id];
    const where = ['a.school_id=$1'];
    if (req.user.role === 'student') {
      const student = await query('SELECT class_id FROM students WHERE user_id=$1 AND school_id=$2', [req.user.id, req.user.school_id]);
      values.push(student.rows[0]?.class_id ?? -1);
      where.push("a.audience IN ('all','students')", `(a.class_id IS NULL OR a.class_id=$${values.length})`);
    } else if (['teacher', 'class_teacher'].includes(req.user.role)) where.push("a.audience IN ('all','teachers')");
    const result = await query(`SELECT a.id,a.title,a.content,a.priority,a.audience,a.class_id,a.created_at,
        concat_ws(' ',u.first_name,u.middle_name,u.last_name) AS author
      FROM announcements a JOIN users u ON u.id=a.author_id WHERE ${where.join(' AND ')}
      ORDER BY a.created_at DESC LIMIT 100`, values);
    return ok(res, result.rows);
  } catch (error) { return next(error); }
});

announcementsRouter.post('/announcements', requireAuth(...ADMIN_ROLES), async (req, res, next) => {
  try {
    const d = req.body || {}, title = typeof d.title === 'string' ? d.title.trim() : '', content = typeof d.content === 'string' ? d.content.trim() : '';
    const errors = {};
    if (!title) errors.title = 'Title is required';
    if (!content) errors.content = 'Content is required';
    if (!['all', 'students', 'parents', 'teachers'].includes(d.audience ?? 'all')) errors.audience = 'Invalid audience';
    if (!['normal', 'important', 'urgent'].includes(d.priority ?? 'normal')) errors.priority = 'Invalid priority';
    if (d.class_id) {
      const klass = await query('SELECT 1 FROM classes WHERE id=$1 AND school_id=$2', [d.class_id, req.user.school_id]);
      if (!klass.rowCount) errors.class_id = 'Class not found';
    }
    if (Object.keys(errors).length) return err(res, 'Please fix the highlighted fields', 422, errors);
    const announcement = await withTransaction(async (client) => {
      const created = await client.query(`INSERT INTO announcements (school_id,author_id,title,content,priority,audience,class_id,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,NOW()) RETURNING *`,
      [req.user.school_id, req.user.id, title, content, d.priority || 'normal', d.audience || 'all', d.class_id || null]);
      const row = created.rows[0];
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,entity_id,details,ip_address,created_at)
        VALUES ($1,$2,'announcement.created','announcement',$3,$4,$5,NOW())`,
      [req.user.school_id, req.user.id, row.id, { title }, req.ip]);
      return { ...row, author: req.user.first_name + (req.user.middle_name ? ` ${req.user.middle_name}` : '') + ` ${req.user.last_name}` };
    });
    return ok(res, announcement, 201);
  } catch (error) { return next(error); }
});
