import { query } from '../config/database.js';

export async function studentStatement(schoolId, studentId) {
  const [rows, termRows] = await Promise.all([
    query(`SELECT t.id AS term_id,t.name AS term,ay.name AS year,
      COALESCE((SELECT SUM(sf.amount_due) FROM student_fees sf WHERE sf.school_id=$1 AND sf.student_id=$2 AND sf.term_id=t.id),0)::numeric AS due,
      COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.school_id=$1 AND p.student_id=$2 AND p.term_id=t.id AND p.status='confirmed'),0)::numeric AS paid
      FROM terms t JOIN academic_years ay ON ay.id=t.academic_year_id WHERE t.school_id=$1
      AND (EXISTS (SELECT 1 FROM student_fees sf WHERE sf.term_id=t.id AND sf.student_id=$2)
        OR EXISTS (SELECT 1 FROM payments p WHERE p.term_id=t.id AND p.student_id=$2)) ORDER BY t.id`, [schoolId, studentId]),
    query(`SELECT sf.description,sf.amount_due,t.name AS term,ay.name AS year FROM student_fees sf
      JOIN terms t ON t.id=sf.term_id JOIN academic_years ay ON ay.id=t.academic_year_id
      WHERE sf.school_id=$1 AND sf.student_id=$2 ORDER BY sf.term_id`, [schoolId, studentId]),
  ]);
  const perTerm = rows.rows.map((r) => ({ term_id: r.term_id, term: r.term, year: r.year,
    due: Number(r.due), paid: Number(r.paid), balance: Number(r.due) - Number(r.paid) }));
  const totalDue = perTerm.reduce((n, r) => n + r.due, 0), totalPaid = perTerm.reduce((n, r) => n + r.paid, 0);
  const [payments, terms] = await Promise.all([
    query(`SELECT p.id,p.amount,p.method,p.reference,p.receipt_no,p.paid_at,t.name AS term,ay.name AS year
      FROM payments p JOIN terms t ON t.id=p.term_id JOIN academic_years ay ON ay.id=t.academic_year_id
      WHERE p.school_id=$1 AND p.student_id=$2 ORDER BY p.paid_at DESC`, [schoolId, studentId]),
    Promise.resolve(termRows.rows),
  ]);
  return { total_due: totalDue, total_paid: totalPaid, balance: totalDue - totalPaid, per_term: perTerm,
    items: terms.map((r) => ({ term: r.term, year: r.year, description: r.description, amount: Number(r.amount_due) })),
    payments: payments.rows.map((p) => ({ id: p.id, amount: Number(p.amount), method: p.method,
      reference: p.reference, receipt_no: p.receipt_no, term: p.term, year: p.year, paid_at: p.paid_at })) };
}
