import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { query, withTransaction } from '../config/database.js';
import { ADMIN_ROLES, requireAuth } from '../middleware/authentication.js';
import { err, ok } from '../utils/responses.js';

export const admissionsRouter = Router();
const EDITABLE = ['first_name', 'middle_name', 'last_name', 'date_of_birth', 'gender', 'nationality', 'county',
  'previous_school', 'applying_class_id', 'guardian_name', 'guardian_relationship', 'guardian_phone', 'guardian_email',
  'emergency_contact_name', 'emergency_contact_phone'];
const REQUIRED = { first_name: 'First name', last_name: 'Last name', date_of_birth: 'Date of birth', gender: 'Gender',
  nationality: 'Nationality', applying_class_id: 'Class applying for', guardian_name: 'Parent/guardian name',
  guardian_relationship: 'Relationship', guardian_phone: 'Parent/guardian phone', emergency_contact_name: 'Emergency contact name',
  emergency_contact_phone: 'Emergency contact phone' };
const ADMIN = requireAuth(...ADMIN_ROLES);
const normalizePhone = (value) => {
  if (typeof value !== 'string') return null;
  let digits = value.replace(/[\s\-()]/g, '').replace(/^\+/, '');
  if (/^0[17]\d{8}$/.test(digits)) digits = `254${digits.slice(1)}`;
  return /^254[17]\d{8}$/.test(digits) ? `+${digits}` : null;
};

async function loadApplication(client, id, schoolId) {
  const result = await client.query(`SELECT a.*, c.name AS class_name, u.email, u.phone, s.id AS enrolled_student_id
    FROM student_applications a LEFT JOIN classes c ON c.id=a.applying_class_id
    JOIN users u ON u.id=a.applicant_user_id LEFT JOIN students s ON s.id=a.student_id
    WHERE a.id=$1 AND a.school_id=$2`, [id, schoolId]);
  const application = result.rows[0];
  if (application) {
    const docs = await client.query('SELECT id,doc_type,file_name,file_url,uploaded_at FROM application_documents WHERE application_id=$1', [application.id]);
    application.documents = docs.rows;
  }
  return application;
}

function applicationJson(a, detail = false) {
  if (!a) return null;
  const body = { id: a.id, reference_no: a.reference_no, status: a.status, first_name: a.first_name,
    last_name: a.last_name, applicant_name: [a.first_name, a.middle_name, a.last_name].filter(Boolean).join(' '),
    applying_class: a.class_name || null, applying_class_id: a.applying_class_id,
    submitted_at: a.submitted_at?.toISOString?.() || a.submitted_at || null, review_note: a.review_note };
  if (detail) {
    for (const key of EDITABLE) body[key] = key === 'date_of_birth' ? (a[key]?.toISOString?.().slice(0, 10) || a[key] || null) : a[key];
    body.middle_name = a.middle_name;
    body.email = a.email;
    body.phone = a.phone;
    body.student_id = a.student_id;
    body.documents = a.documents || [];
  }
  return body;
}

async function validateUpdates(payload, schoolId, client) {
  const errors = {}, updates = {};
  for (const key of EDITABLE) {
    if (!Object.hasOwn(payload, key)) continue;
    let value = typeof payload[key] === 'string' ? payload[key].trim() : payload[key];
    if (value === '' || value === null) { updates[key] = null; continue; }
    if (key === 'date_of_birth') {
      const date = typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
      if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value || value >= new Date().toISOString().slice(0, 10) || date.getUTCFullYear() < 1990)
        errors[key] = 'Enter a valid date of birth (YYYY-MM-DD)';
      else updates[key] = value;
    } else if (['guardian_phone', 'emergency_contact_phone'].includes(key)) {
      const phone = normalizePhone(value);
      if (!phone) errors[key] = 'Enter a valid Kenyan phone number, e.g. 0712 345 678';
      else updates[key] = phone;
    } else if (key === 'guardian_email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
      errors[key] = 'Enter a valid email address';
    } else if (key === 'gender' && !['male', 'female'].includes(String(value).toLowerCase())) {
      errors[key] = 'Select Male or Female';
    } else if (key === 'applying_class_id') {
      const found = Number.isInteger(value) ? await client.query('SELECT 1 FROM classes WHERE id=$1 AND school_id=$2', [value, schoolId]) : { rowCount: 0 };
      if (!found.rowCount) errors[key] = 'Select a valid class';
      else updates[key] = value;
    } else if (typeof value === 'string' && value.length > 200) errors[key] = 'Too long';
    else updates[key] = key === 'gender' ? String(value).toLowerCase() : value;
  }
  return { errors, updates };
}

async function saveUpdates(client, id, updates) {
  const keys = Object.keys(updates);
  if (!keys.length) return;
  const assignments = keys.map((key, i) => `${key}=$${i + 1}`).join(',');
  await client.query(`UPDATE student_applications SET ${assignments},updated_at=NOW() WHERE id=$${keys.length + 1}`,
    [...keys.map((key) => updates[key]), id]);
}

admissionsRouter.get('/admissions/my', requireAuth('student'), async (req, res, next) => {
  try {
    const result = await query(`SELECT a.*,c.name AS class_name,u.email,u.phone FROM student_applications a
      LEFT JOIN classes c ON c.id=a.applying_class_id JOIN users u ON u.id=a.applicant_user_id
      WHERE a.applicant_user_id=$1 AND a.school_id=$2 LIMIT 1`, [req.user.id, req.user.school_id]);
    return ok(res, applicationJson(result.rows[0], true));
  } catch (error) { return next(error); }
});

admissionsRouter.put('/admissions/my', requireAuth('student'), async (req, res, next) => {
  try {
    const result = await withTransaction(async (client) => {
      const found = await client.query('SELECT * FROM student_applications WHERE applicant_user_id=$1 AND school_id=$2 FOR UPDATE', [req.user.id, req.user.school_id]);
      const a = found.rows[0];
      if (!a) return { error: ['No application found', 404] };
      if (!['draft', 'changes_required'].includes(a.status)) return { error: ['This application can no longer be edited', 409] };
      const checked = await validateUpdates(req.body || {}, req.user.school_id, client);
      if (Object.keys(checked.errors).length) return { error: ['Please fix the highlighted fields', 422, checked.errors] };
      await saveUpdates(client, a.id, checked.updates);
      return { application: await loadApplication(client, a.id, req.user.school_id) };
    });
    if (result.error) return err(res, ...result.error);
    return ok(res, applicationJson(result.application, true), 200, 'Draft saved');
  } catch (error) { return next(error); }
});

admissionsRouter.post('/admissions/my/submit', requireAuth('student'), async (req, res, next) => {
  try {
    const result = await withTransaction(async (client) => {
      const found = await client.query('SELECT * FROM student_applications WHERE applicant_user_id=$1 AND school_id=$2 FOR UPDATE', [req.user.id, req.user.school_id]);
      const a = found.rows[0];
      if (!a) return { error: ['No application found', 404] };
      if (!['draft', 'changes_required'].includes(a.status)) return { error: ['This application has already been submitted', 409] };
      if (req.body && Object.keys(req.body).length) {
        const checked = await validateUpdates(req.body, req.user.school_id, client);
        if (Object.keys(checked.errors).length) return { error: ['Please fix the highlighted fields', 422, checked.errors] };
        await saveUpdates(client, a.id, checked.updates);
        Object.assign(a, checked.updates);
      }
      const missing = Object.fromEntries(Object.entries(REQUIRED).filter(([key]) => !a[key]).map(([key, label]) => [key, `${label} is required`]));
      if (Object.keys(missing).length) return { error: ['Complete all required fields before submitting', 422, missing] };
      let reference;
      for (let attempt = 0; attempt < 5; attempt++) {
        reference = `ELM-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
        const used = await client.query('SELECT 1 FROM student_applications WHERE reference_no=$1', [reference]);
        if (!used.rowCount) break;
        reference = null;
      }
      if (!reference) throw new Error('Could not allocate a unique application reference');
      await client.query(`UPDATE student_applications SET status='submitted',reference_no=$1,submitted_at=NOW(),updated_at=NOW() WHERE id=$2`, [reference, a.id]);
      return { application: await loadApplication(client, a.id, req.user.school_id), reference };
    });
    if (result.error) return err(res, ...result.error);
    return ok(res, applicationJson(result.application, true), 200, `Application submitted. Your reference number is ${result.reference}`);
  } catch (error) { return next(error); }
});

admissionsRouter.get('/admissions', ADMIN, async (req, res, next) => {
  try {
    const values = [req.user.school_id], where = ['a.school_id=$1', "a.status <> 'draft'"];
    if (req.query.status) { values.push(req.query.status); where.push(`a.status=$${values.length}`); }
    if (req.query.q) {
      values.push(`%${String(req.query.q).trim()}%`);
      where.push(`(a.reference_no ILIKE $${values.length} OR a.first_name ILIKE $${values.length} OR a.last_name ILIKE $${values.length})`);
    }
    const page = Math.max(1, Number.parseInt(req.query.page || '1', 10) || 1);
    const per = Math.min(100, Math.max(1, Number.parseInt(req.query.per_page || '20', 10) || 20));
    const count = await query(`SELECT COUNT(*)::int AS total FROM student_applications a WHERE ${where.join(' AND ')}`, values);
    values.push(per, (page - 1) * per);
    const rows = await query(`SELECT a.*,c.name AS class_name,u.email,u.phone FROM student_applications a
      LEFT JOIN classes c ON c.id=a.applying_class_id JOIN users u ON u.id=a.applicant_user_id
      WHERE ${where.join(' AND ')} ORDER BY a.submitted_at DESC LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
    return ok(res, rows.rows.map((a) => applicationJson(a)), 200, undefined,
      { page, per_page: per, total: count.rows[0].total, pages: Math.ceil(count.rows[0].total / per) });
  } catch (error) { return next(error); }
});

admissionsRouter.get('/admissions/:app_id', ADMIN, async (req, res, next) => {
  try {
    const a = await loadApplication({ query }, req.params.app_id, req.user.school_id);
    if (!a || a.status === 'draft') return err(res, 'Application not found', 404);
    return ok(res, applicationJson(a, true));
  } catch (error) { return next(error); }
});

admissionsRouter.post('/admissions/:app_id/review', ADMIN, async (req, res, next) => {
  try {
    const d = req.body || {}, action = d.action, note = typeof d.note === 'string' ? d.note.trim() : '';
    const allowed = { under_review: ['submitted', 'changes_required'], changes_required: ['submitted', 'under_review'], rejected: ['submitted', 'under_review', 'changes_required'] };
    if (!allowed[action]) return err(res, 'Action must be under_review, changes_required or rejected', 422);
    if (['changes_required', 'rejected'].includes(action) && !note) return err(res, 'A note is required so the applicant knows why', 422, { note: 'Note is required' });
    const result = await withTransaction(async (client) => {
      const found = await client.query('SELECT * FROM student_applications WHERE id=$1 AND school_id=$2 FOR UPDATE', [req.params.app_id, req.user.school_id]);
      const a = found.rows[0];
      if (!a || a.status === 'draft') return { error: ['Application not found', 404] };
      if (!allowed[action].includes(a.status)) return { error: [`Cannot move an application from ${a.status} to ${action}`, 409] };
      await client.query('UPDATE student_applications SET status=$1,review_note=$2,reviewed_by=$3,reviewed_at=NOW(),updated_at=NOW() WHERE id=$4',
        [action, note || null, req.user.id, a.id]);
      await client.query('INSERT INTO audit_logs (school_id,user_id,action,entity,entity_id,details,ip_address,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())',
        [req.user.school_id, req.user.id, `application.${action}`, 'application', a.id, { note }, req.ip]);
      return { application: await loadApplication(client, a.id, req.user.school_id) };
    });
    if (result.error) return err(res, ...result.error);
    return ok(res, applicationJson(result.application, true));
  } catch (error) { return next(error); }
});

admissionsRouter.post('/admissions/:app_id/approve', ADMIN, async (req, res, next) => {
  try {
    const d = req.body || {};
    if (!d.class_id) return err(res, 'Assign a class before approving', 422, { class_id: 'Class is required' });
    const result = await withTransaction(async (client) => {
      const found = await client.query(`SELECT a.*,u.email AS applicant_email,u.phone AS applicant_phone,s.admission_prefix
        FROM student_applications a JOIN users u ON u.id=a.applicant_user_id JOIN schools s ON s.id=a.school_id
        WHERE a.id=$1 AND a.school_id=$2 FOR UPDATE OF a`, [req.params.app_id, req.user.school_id]);
      const a = found.rows[0];
      if (!a || a.status === 'draft') return { error: ['Application not found', 404] };
      if (!['submitted', 'under_review'].includes(a.status)) return { error: [`An application that is ${a.status} cannot be approved`, 409] };
      const klass = await client.query('SELECT id FROM classes WHERE id=$1 AND school_id=$2', [d.class_id, req.user.school_id]);
      if (!klass.rowCount) return { error: ['Select a valid class', 422] };
      if (d.stream_id) {
        const stream = await client.query('SELECT id FROM streams WHERE id=$1 AND school_id=$2 AND class_id=$3', [d.stream_id, req.user.school_id, d.class_id]);
        if (!stream.rowCount) return { error: ['That stream does not belong to the selected class', 422] };
      }
      let number = typeof d.admission_number === 'string' ? d.admission_number.trim() : '';
      if (!number) {
        const total = await client.query('SELECT COUNT(*)::int AS n FROM students WHERE school_id=$1', [req.user.school_id]);
        number = `${a.admission_prefix || ''}${String(total.rows[0].n + 1).padStart(4, '0')}/${new Date().getFullYear()}`;
        while ((await client.query('SELECT 1 FROM students WHERE school_id=$1 AND admission_number=$2', [req.user.school_id, number])).rowCount) {
          const m = number.match(/^(.*?)(\d+)\/(\d{4})$/);
          number = `${m[1]}${String(Number(m[2]) + 1).padStart(4, '0')}/${m[3]}`;
        }
      }
      if ((await client.query('SELECT 1 FROM students WHERE school_id=$1 AND admission_number=$2', [req.user.school_id, number])).rowCount)
        return { error: ['That admission number is already in use', 422] };
      const student = await client.query(`INSERT INTO students (school_id,user_id,admission_number,first_name,middle_name,last_name,date_of_birth,
        gender,nationality,county,previous_school,phone,email,class_id,stream_id,status,admitted_on,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'active',CURRENT_DATE,NOW()) RETURNING *`,
      [req.user.school_id, a.applicant_user_id, number, a.first_name, a.middle_name, a.last_name, a.date_of_birth, a.gender,
        a.nationality, a.county, a.previous_school, a.applicant_phone, a.applicant_email, d.class_id, d.stream_id || null]);
      await client.query(`INSERT INTO guardians (school_id,student_id,full_name,relationship_type,phone,email,is_emergency_contact)
        VALUES ($1,$2,$3,$4,$5,$6,false)`, [req.user.school_id, student.rows[0].id, a.guardian_name, a.guardian_relationship, a.guardian_phone, a.guardian_email]);
      if (a.emergency_contact_phone && a.emergency_contact_phone !== a.guardian_phone) await client.query(
        `INSERT INTO guardians (school_id,student_id,full_name,phone,is_emergency_contact) VALUES ($1,$2,$3,$4,true)`,
        [req.user.school_id, student.rows[0].id, a.emergency_contact_name, a.emergency_contact_phone]);
      await client.query(`UPDATE student_applications SET student_id=$1,status='enrolled',review_note=$2,reviewed_by=$3,reviewed_at=NOW(),updated_at=NOW() WHERE id=$4`,
        [student.rows[0].id, (d.note || '').trim() || null, req.user.id, a.id]);
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,entity_id,details,ip_address,created_at) VALUES ($1,$2,'application.approved','application',$3,$4,$5,NOW())`,
        [req.user.school_id, req.user.id, a.id, { student_id: student.rows[0].id, admission_number: number }, req.ip]);
      const detail = await loadApplication(client, a.id, req.user.school_id);
      const roster = await client.query(`SELECT st.*,c.name AS class_name,sm.name AS stream_name FROM students st
        LEFT JOIN classes c ON c.id=st.class_id LEFT JOIN streams sm ON sm.id=st.stream_id WHERE st.id=$1`, [student.rows[0].id]);
      const guardians = await client.query('SELECT * FROM guardians WHERE student_id=$1 ORDER BY id', [student.rows[0].id]);
      const st = roster.rows[0];
      return { application: applicationJson(detail, true), student: { id: st.id, admission_number: st.admission_number,
        full_name: [st.first_name, st.middle_name, st.last_name].filter(Boolean).join(' '), first_name: st.first_name,
        last_name: st.last_name, date_of_birth: st.date_of_birth, gender: st.gender, nationality: st.nationality,
        county: st.county, previous_school: st.previous_school, phone: st.phone, email: st.email, class: st.class_name,
        class_id: st.class_id, stream: st.stream_name, stream_id: st.stream_id, status: st.status, admitted_on: st.admitted_on,
        guardians: guardians.rows.map((g) => ({ id: g.id, full_name: g.full_name, relationship: g.relationship_type,
          phone: g.phone, email: g.email, is_emergency_contact: g.is_emergency_contact, has_account: Boolean(g.user_id) })) } };
    });
    if (result.error) return err(res, ...result.error);
    return ok(res, { application: result.application, student: result.student }, 200,
      `Approved. Admission number ${result.student.admission_number} assigned.`);
  } catch (error) { return next(error); }
});
