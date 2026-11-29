import { query } from '../config/database.js';

export async function studentStatements(schoolId, studentIds) {
  const ids = [...new Set(studentIds.map(Number).filter(Number.isInteger))];
  const output = new Map(ids.map((id) => [id, { total_due: 0, total_paid: 0, balance: 0, per_term: [], items: [], payments: [] }]));
  if (!ids.length) return output;

  const [terms, items, payments] = await Promise.all([
    query(`WITH student_terms AS (
        SELECT student_id,term_id FROM student_fees WHERE school_id=$1 AND student_id=ANY($2::int[])
        UNION SELECT student_id,term_id FROM payments WHERE school_id=$1 AND student_id=ANY($2::int[])
      ), dues AS (
        SELECT student_id,term_id,SUM(amount_due) AS amount FROM student_fees
        WHERE school_id=$1 AND student_id=ANY($2::int[]) GROUP BY student_id,term_id
      ), paid AS (
        SELECT student_id,term_id,SUM(amount) AS amount FROM payments
        WHERE school_id=$1 AND student_id=ANY($2::int[]) AND status='confirmed' GROUP BY student_id,term_id
      )
      SELECT st.student_id,t.id AS term_id,t.name AS term,ay.name AS year,
        COALESCE(dues.amount,0)::numeric AS due,COALESCE(paid.amount,0)::numeric AS paid
      FROM student_terms st JOIN terms t ON t.id=st.term_id
      JOIN academic_years ay ON ay.id=t.academic_year_id
      LEFT JOIN dues ON dues.student_id=st.student_id AND dues.term_id=st.term_id
      LEFT JOIN paid ON paid.student_id=st.student_id AND paid.term_id=st.term_id
      WHERE t.school_id=$1 ORDER BY st.student_id,t.id`, [schoolId, ids]),
    query(`SELECT sf.student_id,sf.description,sf.amount_due,t.name AS term,ay.name AS year
      FROM student_fees sf JOIN terms t ON t.id=sf.term_id JOIN academic_years ay ON ay.id=t.academic_year_id
      WHERE sf.school_id=$1 AND sf.student_id=ANY($2::int[]) ORDER BY sf.student_id,sf.term_id`, [schoolId, ids]),
    query(`SELECT p.student_id,p.id,p.amount,p.method,p.reference,p.receipt_no,p.paid_at,t.name AS term,ay.name AS year
      FROM payments p JOIN terms t ON t.id=p.term_id JOIN academic_years ay ON ay.id=t.academic_year_id
      WHERE p.school_id=$1 AND p.student_id=ANY($2::int[]) ORDER BY p.student_id,p.paid_at DESC`, [schoolId, ids]),
  ]);

  for (const row of terms.rows) {
    const statement = output.get(row.student_id);
    const due = Number(row.due), paid = Number(row.paid);
    statement.per_term.push({ term_id: row.term_id, term: row.term, year: row.year, due, paid, balance: due - paid });
    statement.total_due += due;
    statement.total_paid += paid;
  }
  for (const row of items.rows) output.get(row.student_id)?.items.push({ term: row.term, year: row.year, description: row.description, amount: Number(row.amount_due) });
  for (const row of payments.rows) output.get(row.student_id)?.payments.push({ id: row.id, amount: Number(row.amount), method: row.method,
    reference: row.reference, receipt_no: row.receipt_no, term: row.term, year: row.year, paid_at: row.paid_at });
  for (const statement of output.values()) statement.balance = statement.total_due - statement.total_paid;
  return output;
}

export async function studentStatement(schoolId, studentId) {
  return (await studentStatements(schoolId, [studentId])).get(Number(studentId));
}
