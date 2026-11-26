import { Router } from 'express';
import { query, withTransaction } from '../config/database.js';
import { ADMIN_ROLES, requireAuth, TEACHER_ROLES } from '../middleware/authentication.js';
import { err, ok } from '../utils/responses.js';

export const academicsRouter = Router();
const anySchoolUser = ['student', 'parent', 'teacher', 'class_teacher', 'bursar', ...ADMIN_ROLES];
const clean = (v) => typeof v === 'string' ? v.trim() : v;

async function canTeach(user, classId, subjectId) {
  if (ADMIN_ROLES.includes(user.role)) return true;
  const values = [user.id, user.school_id, classId], subject = subjectId ? ' AND subject_id=$4' : '';
  if (subjectId) values.push(subjectId);
  return (await query(`SELECT 1 FROM teacher_assignments WHERE teacher_id=$1 AND school_id=$2 AND class_id=$3${subject} LIMIT 1`, values)).rowCount > 0;
}
async function gradeFor(schoolId, mark) {
  const result = await query('SELECT grade,remark FROM grade_bands WHERE school_id=$1 AND min_mark <= $2 ORDER BY min_mark DESC LIMIT 1', [schoolId, mark]);
  return result.rows[0] || { grade: null, remark: null };
}
async function scopedExists(table, id, schoolId) {
  return (await query(`SELECT id FROM ${table} WHERE id=$1 AND school_id=$2`, [id, schoolId])).rows[0];
}

academicsRouter.get('/classes', requireAuth(...anySchoolUser), async (req, res, next) => {
  try {
    const [classes, streams] = await Promise.all([
      query('SELECT id,name,level_order FROM classes WHERE school_id=$1 ORDER BY level_order', [req.user.school_id]),
      query('SELECT id,name,class_id FROM streams WHERE school_id=$1 ORDER BY id', [req.user.school_id]),
    ]);
    const byClass = new Map();
    for (const stream of streams.rows) byClass.set(stream.class_id, [...(byClass.get(stream.class_id) || []), { id: stream.id, name: stream.name, class_id: stream.class_id }]);
    return ok(res, classes.rows.map((row) => ({ ...row, streams: byClass.get(row.id) || [] })));
  } catch (error) { return next(error); }
});

academicsRouter.post('/classes', requireAuth(...ADMIN_ROLES), async (req, res, next) => {
  try {
    const name = clean(req.body?.name);
    if (!name) return err(res, 'Class name is required', 422, { name: 'Required' });
    if ((await query('SELECT 1 FROM classes WHERE school_id=$1 AND name=$2', [req.user.school_id, name])).rowCount) return err(res, 'That class already exists', 409);
    const level = Number.parseInt(req.body?.level_order || '0', 10);
    const row = await withTransaction(async (client) => {
      const created = await client.query('INSERT INTO classes (school_id,name,level_order) VALUES ($1,$2,$3) RETURNING id,name,level_order',
        [req.user.school_id, name, Number.isFinite(level) ? level : 0]);
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,details,ip_address,created_at)
        VALUES ($1,$2,'class.created','class',$3,$4,NOW())`, [req.user.school_id, req.user.id, { name }, req.ip]);
      return created.rows[0];
    });
    return ok(res, { ...row, streams: [] }, 201);
  } catch (error) { return next(error); }
});

academicsRouter.post('/classes/:class_id/streams', requireAuth(...ADMIN_ROLES), async (req, res, next) => {
  try {
    const klass = await scopedExists('classes', req.params.class_id, req.user.school_id);
    if (!klass) return err(res, 'Class not found', 404);
    const name = clean(req.body?.name);
    if (!name) return err(res, 'Stream name is required', 422, { name: 'Required' });
    if ((await query('SELECT 1 FROM streams WHERE class_id=$1 AND name=$2', [klass.id, name])).rowCount) return err(res, 'That stream already exists in this class', 409);
    const result = await query('INSERT INTO streams (school_id,class_id,name) VALUES ($1,$2,$3) RETURNING id,name,class_id', [req.user.school_id, klass.id, name]);
    return ok(res, result.rows[0], 201);
  } catch (error) { return next(error); }
});

academicsRouter.get('/subjects', requireAuth(...anySchoolUser), async (req, res, next) => {
  try { const r = await query('SELECT id,name,code FROM subjects WHERE school_id=$1 ORDER BY name', [req.user.school_id]); return ok(res, r.rows); }
  catch (error) { return next(error); }
});

academicsRouter.post('/subjects', requireAuth(...ADMIN_ROLES), async (req, res, next) => {
  try {
    const name = clean(req.body?.name);
    if (!name) return err(res, 'Subject name is required', 422, { name: 'Required' });
    if ((await query('SELECT 1 FROM subjects WHERE school_id=$1 AND name=$2', [req.user.school_id, name])).rowCount) return err(res, 'That subject already exists', 409);
    const r = await query('INSERT INTO subjects (school_id,name,code) VALUES ($1,$2,$3) RETURNING id,name,code', [req.user.school_id, name, clean(req.body?.code) || null]);
    return ok(res, r.rows[0], 201);
  } catch (error) { return next(error); }
});

academicsRouter.get('/terms', requireAuth(...anySchoolUser), async (req, res, next) => {
  try {
    const result = await query(`SELECT t.id,t.name,ay.name AS year,t.start_date,t.end_date,t.is_current FROM terms t
      JOIN academic_years ay ON ay.id=t.academic_year_id WHERE t.school_id=$1 ORDER BY t.id DESC`, [req.user.school_id]);
    return ok(res, result.rows);
  } catch (error) { return next(error); }
});

academicsRouter.get('/grading', requireAuth(...anySchoolUser), async (req, res, next) => {
  try {
    const result = await query('SELECT min_mark,grade,remark FROM grade_bands WHERE school_id=$1 ORDER BY min_mark DESC', [req.user.school_id]);
    return ok(res, result.rows.map((r) => ({ ...r, min_mark: Number(r.min_mark) })));
  } catch (error) { return next(error); }
});

academicsRouter.get('/exams', requireAuth(...ADMIN_ROLES, ...TEACHER_ROLES), async (req, res, next) => {
  try {
    const values = [req.user.school_id], where = ['e.school_id=$1'];
    if (TEACHER_ROLES.includes(req.user.role)) {
      values.push(req.user.id); where.push(`EXISTS (SELECT 1 FROM teacher_assignments ta WHERE ta.teacher_id=$${values.length} AND ta.school_id=e.school_id AND ta.class_id=e.class_id)`);
    }
    if (req.query.class_id) { values.push(req.query.class_id); where.push(`e.class_id=$${values.length}`); }
    const result = await query(`SELECT e.id,e.name,e.class_id,e.max_score,t.name AS term,ay.name AS year FROM exams e
      JOIN terms t ON t.id=e.term_id JOIN academic_years ay ON ay.id=t.academic_year_id WHERE ${where.join(' AND ')} ORDER BY e.id DESC`, values);
    return ok(res, result.rows);
  } catch (error) { return next(error); }
});

academicsRouter.post('/exams', requireAuth(...ADMIN_ROLES, ...TEACHER_ROLES), async (req, res, next) => {
  try {
    const d = req.body || {}, term = await scopedExists('terms', d.term_id, req.user.school_id), klass = await scopedExists('classes', d.class_id, req.user.school_id);
    const maxScore = Number.parseInt(d.max_score || '100', 10), name = clean(d.name);
    if (!term || !klass || !name || !Number.isInteger(maxScore) || maxScore < 1 || maxScore > 1000)
      return err(res, 'name, term_id and class_id are required and must belong to your school', 422);
    if (!await canTeach(req.user, klass.id)) return err(res, 'You are not assigned to that class', 403);
    const created = await withTransaction(async (client) => {
      const row = await client.query(`INSERT INTO exams (school_id,term_id,class_id,name,max_score) VALUES ($1,$2,$3,$4,$5)
        RETURNING id,name,class_id,max_score`, [req.user.school_id, term.id, klass.id, name, maxScore]);
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,entity_id,details,ip_address,created_at)
        VALUES ($1,$2,'exam.created','exam',$3,$4,$5,NOW())`, [req.user.school_id, req.user.id, row.rows[0].id, { name, class_id: klass.id }, req.ip]);
      return row.rows[0];
    });
    return ok(res, created, 201);
  } catch (error) { return next(error); }
});

academicsRouter.get('/results', requireAuth(...ADMIN_ROLES, ...TEACHER_ROLES), async (req, res, next) => {
  try {
    const exam = await scopedExists('exams', req.query.exam_id, req.user.school_id), subject = await scopedExists('subjects', req.query.subject_id, req.user.school_id);
    if (!exam || !subject) return err(res, 'Exam or subject not found', 404);
    const examDetail = (await query(`SELECT e.id,e.name,e.class_id,e.max_score,t.name AS term FROM exams e JOIN terms t ON t.id=e.term_id WHERE e.id=$1`, [exam.id])).rows[0];
    if (!await canTeach(req.user, examDetail.class_id, subject.id)) return err(res, 'You are not assigned to teach this subject in this class', 403);
    const [subjectResult, students, saved, bands] = await Promise.all([
      query('SELECT id,name,code FROM subjects WHERE id=$1', [subject.id]),
      query(`SELECT s.id,s.first_name,s.middle_name,s.last_name,s.admission_number,st.name AS stream
        FROM students s LEFT JOIN streams st ON st.id=s.stream_id WHERE s.school_id=$1 AND s.class_id=$2 AND s.status='active'
        ORDER BY s.first_name,s.last_name`, [req.user.school_id, examDetail.class_id]),
      query('SELECT student_id,marks,remark FROM exam_results WHERE exam_id=$1 AND subject_id=$2', [exam.id, subject.id]),
      query('SELECT min_mark,grade FROM grade_bands WHERE school_id=$1 ORDER BY min_mark DESC', [req.user.school_id]),
    ]);
    const marks = new Map(saved.rows.map((r) => [r.student_id, r])), bandFor = (n) => bands.rows.find((b) => n >= Number(b.min_mark))?.grade || null;
    return ok(res, { exam: { id: examDetail.id, name: examDetail.name, max_score: examDetail.max_score, term: examDetail.term },
      subject: subjectResult.rows[0], students: students.rows.map((s) => {
        const r = marks.get(s.id), percentage = r ? Number(r.marks) / examDetail.max_score * 100 : null;
        return { student_id: s.id, full_name: [s.first_name, s.middle_name, s.last_name].filter(Boolean).join(' '),
          admission_number: s.admission_number, stream: s.stream, marks: r ? Number(r.marks) : null,
          remark: r?.remark ?? null, grade: percentage === null ? null : bandFor(percentage) };
      }) });
  } catch (error) { return next(error); }
});

academicsRouter.post('/results', requireAuth(...ADMIN_ROLES, ...TEACHER_ROLES), async (req, res, next) => {
  try {
    const d = req.body || {}, examRow = await query('SELECT id,class_id,max_score FROM exams WHERE id=$1 AND school_id=$2', [d.exam_id, req.user.school_id]);
    const subject = await scopedExists('subjects', d.subject_id, req.user.school_id);
    if (!examRow.rowCount || !subject) return err(res, 'Exam or subject not found', 404);
    const exam = examRow.rows[0];
    if (!await canTeach(req.user, exam.class_id, subject.id)) return err(res, 'You are not assigned to teach this subject in this class', 403);
    const entries = Array.isArray(d.entries) ? d.entries : [], errors = {}, seen = new Set();
    if (!entries.length) return err(res, 'No entries supplied', 422);
    const ids = entries.map((e) => e?.student_id).filter(Number.isInteger);
    const studentRows = await query(`SELECT id,first_name,middle_name,last_name,class_id FROM students WHERE school_id=$1 AND id=ANY($2::int[])`, [req.user.school_id, ids]);
    const byId = new Map(studentRows.rows.map((r) => [r.id, r]));
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i] || {}, student = byId.get(entry.student_id), marks = Number(entry.marks);
      if (entry.marks === null || entry.marks === '' || !Number.isFinite(marks)) errors[String(i)] = 'Marks must be a number';
      else if (!student) errors[String(i)] = 'Student not found in your school';
      else if (student.class_id !== exam.class_id) errors[String(i)] = `${[student.first_name, student.middle_name, student.last_name].filter(Boolean).join(' ')} is not in this exam\'s class`;
      else if (seen.has(student.id)) errors[String(i)] = 'Duplicate student in the same submission';
      else if (marks < 0 || marks > exam.max_score) errors[String(i)] = `Marks must be between 0 and ${exam.max_score}`;
      else seen.add(student.id);
    }
    if (Object.keys(errors).length) return err(res, 'Some entries are invalid', 422, errors);
    await withTransaction(async (client) => {
      for (const entry of entries) await client.query(`INSERT INTO exam_results (school_id,exam_id,student_id,subject_id,marks,remark)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (exam_id,student_id,subject_id) DO UPDATE SET marks=EXCLUDED.marks,remark=EXCLUDED.remark`,
      [req.user.school_id, exam.id, entry.student_id, subject.id, Number(entry.marks), clean(entry.remark) || null]);
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,entity_id,details,ip_address,created_at)
        VALUES ($1,$2,'results.entered','exam',$3,$4,$5,NOW())`, [req.user.school_id, req.user.id, exam.id, { subject_id: subject.id, count: entries.length }, req.ip]);
    });
    return ok(res, null, 200, `${entries.length} results saved`);
  } catch (error) { return next(error); }
});

academicsRouter.post('/timetable', requireAuth(...ADMIN_ROLES), async (req, res, next) => {
  try {
    const d = req.body || {}, klass = await scopedExists('classes', d.class_id, req.user.school_id);
    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!timePattern.test(d.start_time || '') || !timePattern.test(d.end_time || '')) return err(res, 'start_time and end_time must be HH:MM', 422);
    if (!klass || !Number.isInteger(d.day_of_week) || d.day_of_week < 1 || d.day_of_week > 7 || d.end_time <= d.start_time)
      return err(res, 'Invalid class, day or time range', 422);
    const subject = d.subject_id ? await scopedExists('subjects', d.subject_id, req.user.school_id) : null;
    if (d.subject_id && !subject) return err(res, 'Subject not found', 404);
    if (d.stream_id) {
      const stream = await query('SELECT id FROM streams WHERE id=$1 AND school_id=$2 AND class_id=$3', [d.stream_id, req.user.school_id, klass.id]);
      if (!stream.rowCount) return err(res, 'Stream not found in this class', 404);
    }
    const title = clean(d.title), teacher = clean(d.teacher_name);
    if (!subject && !title) return err(res, 'Provide a subject or a title (e.g. Break)', 422);
    const result = await query(`INSERT INTO timetable_entries (school_id,class_id,stream_id,day_of_week,start_time,end_time,subject_id,title,teacher_name)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,day_of_week,start_time,end_time,title,teacher_name`,
    [req.user.school_id, klass.id, d.stream_id || null, d.day_of_week, d.start_time, d.end_time, subject?.id || null, title || null, teacher || null]);
    const row = result.rows[0];
    return ok(res, { id: row.id, day_of_week: row.day_of_week, start_time: String(row.start_time).slice(0, 5),
      end_time: String(row.end_time).slice(0, 5), title: subject ? (await query('SELECT name FROM subjects WHERE id=$1', [subject.id])).rows[0].name : row.title,
      teacher: row.teacher_name }, 201);
  } catch (error) { return next(error); }
});
