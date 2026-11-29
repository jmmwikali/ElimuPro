import { Router } from 'express';
import { query, withTransaction } from '../config/database.js';
import { ADMIN_ROLES, requireAuth } from '../middleware/authentication.js';
import { studentStatement, studentStatements } from '../services/finance.js';
import { mpesaConfigured, startMpesaStk } from '../services/mpesa.js';
import { err, ok } from '../utils/responses.js';

export const financeRouter = Router();
const financeRoles = [...ADMIN_ROLES, 'bursar'];
const clean = (v) => typeof v === 'string' ? v.trim() : v;
const pageInfo = (req) => {
  const page = Math.max(1, Number.parseInt(req.query.page || '1', 10) || 1);
  const perPage = Math.min(100, Math.max(1, Number.parseInt(req.query.per_page || '20', 10) || 20));
  return { page, perPage, offset: (page - 1) * perPage };
};

financeRouter.get('/fees/structures', requireAuth(...financeRoles), async (req, res, next) => {
  try {
    const result = await query('SELECT id,name,amount,term_id,class_id FROM fee_structures WHERE school_id=$1 ORDER BY id DESC', [req.user.school_id]);
    return ok(res, result.rows.map((r) => ({ ...r, amount: Number(r.amount) })));
  } catch (error) { return next(error); }
});

financeRouter.post('/fees/structures', requireAuth(...financeRoles), async (req, res, next) => {
  try {
    const d = req.body || {}, term = await query('SELECT id FROM terms WHERE id=$1 AND school_id=$2', [d.term_id, req.user.school_id]);
    const amount = Number(d.amount), name = clean(d.name);
    if (!term.rowCount || !name || !Number.isFinite(amount) || amount <= 0) return err(res, 'name, term_id and a positive amount are required', 422);
    if (d.class_id) {
      const klass = await query('SELECT id FROM classes WHERE id=$1 AND school_id=$2', [d.class_id, req.user.school_id]);
      if (!klass.rowCount) return err(res, 'Class not found', 404);
    }
    const row = await withTransaction(async (client) => {
      const result = await client.query(`INSERT INTO fee_structures (school_id,term_id,class_id,name,amount) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [req.user.school_id, d.term_id, d.class_id || null, name, amount]);
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,entity_id,details,ip_address,created_at)
        VALUES ($1,$2,'fee_structure.created','fee_structure',$3,$4,$5,NOW())`,
      [req.user.school_id, req.user.id, result.rows[0].id, { name, amount }, req.ip]);
      return result.rows[0];
    });
    return ok(res, { id: row.id }, 201);
  } catch (error) { return next(error); }
});

financeRouter.post('/fees/assign', requireAuth(...financeRoles), async (req, res, next) => {
  try {
    const term = await query('SELECT id FROM terms WHERE id=$1 AND school_id=$2', [req.body?.term_id, req.user.school_id]);
    if (!term.rowCount) return err(res, 'Term not found', 404);
    const created = await withTransaction(async (client) => {
      const result = await client.query(`INSERT INTO student_fees (school_id,student_id,term_id,fee_structure_id,description,amount_due)
        SELECT s.school_id,s.id,fs.term_id,fs.id,fs.name,fs.amount FROM students s JOIN fee_structures fs
        ON fs.school_id=s.school_id AND fs.term_id=$2 AND (fs.class_id IS NULL OR fs.class_id=s.class_id)
        WHERE s.school_id=$1 AND s.status='active' AND NOT EXISTS
          (SELECT 1 FROM student_fees sf WHERE sf.student_id=s.id AND sf.fee_structure_id=fs.id)
        RETURNING id`, [req.user.school_id, term.rows[0].id]);
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,entity_id,details,ip_address,created_at)
        VALUES ($1,$2,'fees.assigned','term',$3,$4,$5,NOW())`, [req.user.school_id, req.user.id, term.rows[0].id, { created: result.rowCount }, req.ip]);
      return result.rowCount;
    });
    return ok(res, { created });
  } catch (error) { return next(error); }
});

financeRouter.get('/fees/balances', requireAuth(...financeRoles), async (req, res, next) => {
  try {
    const { page, perPage, offset } = pageInfo(req), values = [req.user.school_id], where = ["s.school_id=$1", "s.status='active'"];
    const term = String(req.query.q || '').trim();
    if (term) { values.push(`%${term}%`); where.push(`(s.first_name ILIKE $${values.length} OR s.last_name ILIKE $${values.length} OR s.admission_number ILIKE $${values.length})`); }
    const filter = where.join(' AND '), count = await query(`SELECT COUNT(*)::int AS total FROM students s WHERE ${filter}`, values);
    const rows = await query(`SELECT s.id,s.first_name,s.middle_name,s.last_name,s.admission_number,c.name AS class
      FROM students s LEFT JOIN classes c ON c.id=s.class_id WHERE ${filter} ORDER BY s.first_name LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, perPage, offset]);
    const statements = await studentStatements(req.user.school_id, rows.rows.map((s) => s.id));
    const data = rows.rows.map((s) => {
      const statement = statements.get(s.id);
      return { student_id: s.id, name: [s.first_name, s.middle_name, s.last_name].filter(Boolean).join(' '),
        admission_number: s.admission_number, class: s.class, due: statement.total_due, paid: statement.total_paid, balance: statement.balance };
    });
    return ok(res, data, 200, undefined, { page, per_page: perPage, total: count.rows[0].total, pages: Math.ceil(count.rows[0].total / perPage) });
  } catch (error) { return next(error); }
});

financeRouter.get('/payments', requireAuth(...financeRoles), async (req, res, next) => {
  try {
    const { page, perPage, offset } = pageInfo(req);
    const [count, result] = await Promise.all([
      query('SELECT COUNT(*)::int AS total FROM payments WHERE school_id=$1', [req.user.school_id]),
      query(`SELECT p.id,p.student_id,p.amount,p.method,p.reference,p.receipt_no,p.paid_at,t.name AS term,ay.name AS year
        FROM payments p JOIN terms t ON t.id=p.term_id JOIN academic_years ay ON ay.id=t.academic_year_id
        WHERE p.school_id=$1 ORDER BY p.paid_at DESC LIMIT $2 OFFSET $3`, [req.user.school_id, perPage, offset]),
    ]);
    return ok(res, result.rows.map((r) => ({ id: r.id, student_id: r.student_id, amount: Number(r.amount), method: r.method,
      reference: r.reference, receipt_no: r.receipt_no, paid_at: r.paid_at, term: r.term, year: r.year })), 200, undefined,
    { page, per_page: perPage, total: count.rows[0].total, pages: Math.ceil(count.rows[0].total / perPage) });
  } catch (error) { return next(error); }
});

financeRouter.post('/payments', requireAuth(...financeRoles), async (req, res, next) => {
  try {
    const d = req.body || {}, student = await query('SELECT id FROM students WHERE id=$1 AND school_id=$2', [d.student_id, req.user.school_id]);
    const term = await query('SELECT id FROM terms WHERE id=$1 AND school_id=$2', [d.term_id, req.user.school_id]);
    const amount = Number(d.amount), method = d.method, reference = clean(d.reference);
    if (!student.rowCount || !term.rowCount) return err(res, 'Student or term not found', 404);
    if (!Number.isFinite(amount) || amount <= 0 || !['cash', 'bank', 'mpesa'].includes(method) || !reference)
      return err(res, 'A positive amount, method (cash/bank/mpesa) and reference are required', 422);
    const collision = await query('SELECT 1 FROM payments WHERE school_id=$1 AND reference=$2', [req.user.school_id, reference]);
    if (collision.rowCount) return err(res, 'A payment with this reference was already recorded', 409);
    const payment = await withTransaction(async (client) => {
      await client.query('SELECT id FROM schools WHERE id=$1 FOR UPDATE', [req.user.school_id]);
      const count = await client.query('SELECT COUNT(*)::int AS n FROM payments WHERE school_id=$1', [req.user.school_id]);
      const receipt = `RCT-${new Date().getUTCFullYear()}-${String(count.rows[0].n + 1).padStart(5, '0')}`;
      const inserted = await client.query(`INSERT INTO payments (school_id,student_id,term_id,amount,method,reference,receipt_no,status,recorded_by,paid_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'confirmed',$8,NOW()) RETURNING id,amount,method,reference,receipt_no,paid_at`,
      [req.user.school_id, d.student_id, d.term_id, amount, method, reference, receipt, req.user.id]);
      await client.query(`INSERT INTO audit_logs (school_id,user_id,action,entity,entity_id,details,ip_address,created_at)
        VALUES ($1,$2,'payment.recorded','payment',$3,$4,$5,NOW())`,
      [req.user.school_id, req.user.id, inserted.rows[0].id, { student_id: d.student_id, amount }, req.ip]);
      return inserted.rows[0];
    });
    const detail = await query(`SELECT t.name AS term,ay.name AS year FROM terms t JOIN academic_years ay ON ay.id=t.academic_year_id WHERE t.id=$1`, [d.term_id]);
    return ok(res, { ...payment, amount: Number(payment.amount), term: detail.rows[0].term, year: detail.rows[0].year }, 201);
  } catch (error) { return next(error); }
});

financeRouter.post('/payments/mpesa/stk-push', requireAuth(...financeRoles), async (req, res, next) => {
  if (!mpesaConfigured()) return err(res, 'M-Pesa is not configured on this server. Set the MPESA_* environment variables.', 503);
  const studentId = req.body?.student_id, phone = normalizePhone(req.body?.phone), amount = Number(req.body?.amount);
  try {
    const student = await query('SELECT id,admission_number FROM students WHERE id=$1 AND school_id=$2', [studentId, req.user.school_id]);
    if (!student.rowCount || !phone || !Number.isFinite(amount) || amount <= 0)
      return err(res, 'student_id, phone and a positive amount are required', 422);
    const response = await startMpesaStk(phone, amount, student.rows[0].admission_number);
    return ok(res, response, 200, 'Check your phone and enter your M-Pesa PIN.');
  } catch (error) { return next(error); }
});

function normalizePhone(value) {
  if (typeof value !== 'string') return null;
  let digits = value.replace(/[\s\-()]/g, '').replace(/^\+/, '');
  if (/^0[17]\d{8}$/.test(digits)) digits = `254${digits.slice(1)}`;
  return /^254[17]\d{8}$/.test(digits) ? `+${digits}` : null;
}
