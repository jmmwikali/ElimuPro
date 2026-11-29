import { Router } from 'express';
import { query, withTransaction } from '../config/database.js';
import { ADMIN_ROLES, TEACHER_ROLES, requireAuth } from '../middleware/authentication.js';
import { studentStatement } from '../services/finance.js';
import { err, ok } from '../utils/responses.js';

export const studentsRouter = Router();
const teacherRoles = [...TEACHER_ROLES];
const staffRoles = [...ADMIN_ROLES, 'bursar', ...teacherRoles];
const paginate = (req) => {
  const page = Math.max(1, Number.parseInt(req.query.page || '1', 10) || 1);
  const perPage = Math.min(100, Math.max(1, Number.parseInt(req.query.per_page || '20', 10) || 20));
  return { page, perPage, offset: (page - 1) * perPage };
};
const name = (r) => [r.first_name, r.middle_name, r.last_name].filter(Boolean).join(' ');
function studentJson(s, guardians = []) {
  return { id: s.id, admission_number: s.admission_number, full_name: name(s), first_name: s.first_name, last_name: s.last_name,
    date_of_birth: s.date_of_birth, gender: s.gender, nationality: s.nationality, county: s.county, previous_school: s.previous_school,
    phone: s.phone, email: s.email, class: s.class_name || null, class_id: s.class_id, stream: s.stream_name || null,
    stream_id: s.stream_id, status: s.status, admitted_on: s.admitted_on, guardians };
}
async function getStudent(id, schoolId) {
  const result = await query(`SELECT s.*,c.name AS class_name,st.name AS stream_name FROM students s
    LEFT JOIN classes c ON c.id=s.class_id LEFT JOIN streams st ON st.id=s.stream_id WHERE s.id=$1 AND s.school_id=$2`, [id, schoolId]);
  return result.rows[0];
}
async function guardiansFor(studentId) {
  const r = await query(`SELECT id,full_name,relationship_type,phone,email,is_emergency_contact,user_id FROM guardians WHERE student_id=$1 ORDER BY id`, [studentId]);
  return r.rows.map((g) => ({ id: g.id, full_name: g.full_name, relationship: g.relationship_type, phone: g.phone,
    email: g.email, is_emergency_contact: g.is_emergency_contact, has_account: g.user_id !== null }));
}
async function guardiansForMany(studentIds) {
  if (!studentIds.length) return new Map();
  const r = await query(`SELECT student_id,id,full_name,relationship_type,phone,email,is_emergency_contact,user_id
    FROM guardians WHERE student_id=ANY($1::int[]) ORDER BY student_id,id`, [studentIds]);
  const grouped = new Map(studentIds.map((id) => [id, []]));
  for (const g of r.rows) grouped.get(g.student_id)?.push({ id: g.id, full_name: g.full_name, relationship: g.relationship_type,
    phone: g.phone, email: g.email, is_emergency_contact: g.is_emergency_contact, has_account: g.user_id !== null });
  return grouped;
}
export async function studentResults(s) {
  const r = await query(`SELECT er.exam_id,e.name AS exam,e.max_score,t.name AS term,ay.name AS year,sub.name AS subject,
    er.marks,er.remark FROM exam_results er JOIN exams e ON e.id=er.exam_id JOIN terms t ON t.id=e.term_id
    JOIN academic_years ay ON ay.id=t.academic_year_id JOIN subjects sub ON sub.id=er.subject_id
    WHERE er.school_id=$1 AND er.student_id=$2 ORDER BY er.exam_id DESC`, [s.school_id,s.id]);
  const exams = new Map();
  const bands = (await query('SELECT grade,remark,min_mark FROM grade_bands WHERE school_id=$1 ORDER BY min_mark DESC', [s.school_id])).rows;
  const gradeFor = (mark) => bands.find((band) => Number(band.min_mark) <= mark) || { grade: null, remark: null };
  for (const row of r.rows) {
    const e = exams.get(row.exam_id) || { exam_id: row.exam_id, exam: row.exam, term: row.term, year: row.year, subjects: [] };
    const marks = Number(row.marks), max = Number(row.max_score), percentage = marks / max * 100;
    const grade = gradeFor(percentage);
    e.subjects.push({ subject: row.subject, marks, max, grade: grade.grade ?? null, remark: row.remark || grade.remark || null });
    exams.set(row.exam_id, e);
  }
  return [...exams.values()].map((e) => {
    const pct = e.subjects.map((x) => x.marks / x.max * 100), mean = pct.reduce((a,b) => a+b,0) / pct.length;
    return { ...e, mean: Math.round(mean * 10) / 10, total: e.subjects.reduce((n,x) => n+x.marks,0), mean_grade: gradeFor(mean).grade ?? null };
  });
}
export async function studentTimetable(s) {
  const r = await query(`SELECT te.id,te.day_of_week,te.start_time,te.end_time,te.title,te.teacher_name,sub.name AS subject
    FROM timetable_entries te LEFT JOIN subjects sub ON sub.id=te.subject_id WHERE te.school_id=$1 AND te.class_id=$2
    AND (te.stream_id IS NULL OR te.stream_id=$3) ORDER BY te.day_of_week,te.start_time`, [s.school_id,s.class_id,s.stream_id]);
  const days = {};
  for (const e of r.rows) (days[e.day_of_week] ||= []).push({ id:e.id,day_of_week:e.day_of_week,
    start_time:String(e.start_time).slice(0,5),end_time:String(e.end_time).slice(0,5),title:e.subject || e.title,teacher:e.teacher_name });
  return days;
}
export async function studentAnnouncements(s, limit) {
  const result = await query(`SELECT a.id,a.title,a.content,a.priority,a.audience,a.class_id,a.created_at,u.first_name,u.last_name
    FROM announcements a JOIN users u ON u.id=a.author_id WHERE a.school_id=$1 AND a.audience IN ('all','students')
    AND (a.class_id IS NULL OR a.class_id=$2) ORDER BY a.created_at DESC LIMIT $3`, [s.school_id,s.class_id,limit || 100]);
  return result.rows.map((a) => ({ id:a.id,title:a.title,content:a.content,priority:a.priority,audience:a.audience,
    class_id:a.class_id,author:[a.first_name,a.last_name].filter(Boolean).join(' '),created_at:a.created_at }));
}
async function myStudent(req) { return (await query('SELECT * FROM students WHERE user_id=$1 AND school_id=$2', [req.user.id,req.user.school_id])).rows[0]; }
async function classIdsForTeacher(user) {
  return (await query('SELECT DISTINCT class_id FROM teacher_assignments WHERE teacher_id=$1 AND school_id=$2', [user.id,user.school_id])).rows.map((x) => x.class_id);
}

studentsRouter.get('/students/me', requireAuth('student'), async (req,res,next) => {
  try { const s=await myStudent(req); if(!s) return err(res,'You are not enrolled yet',404);
    const row=await getStudent(s.id,s.school_id); return ok(res,{...studentJson(row,await guardiansFor(s.id)),school:req.user.school}); }
  catch(e){return next(e);}
});
studentsRouter.patch('/students/me', requireAuth('student'), async (req,res,next) => {
  try { const s=await myStudent(req); if(!s) return err(res,'You are not enrolled yet',404);
    const phone=normalizePhone(req.body?.phone); if(!phone) return err(res,'Enter a valid Kenyan phone number',422,{phone:'Invalid phone number'});
    await withTransaction(async(c)=>{await c.query('UPDATE students SET phone=$1 WHERE id=$2',[phone,s.id]);await c.query('UPDATE users SET phone=$1 WHERE id=$2',[phone,req.user.id]);});
    const row=await getStudent(s.id,s.school_id); return ok(res,studentJson(row,await guardiansFor(s.id))); }
  catch(e){return next(e);}
});
studentsRouter.get('/students/me/results', requireAuth('student'), async(req,res,next)=>{try{const s=await myStudent(req);return s?ok(res,await studentResults(s)):err(res,'You are not enrolled yet',404);}catch(e){return next(e);}});
studentsRouter.get('/students/me/fees', requireAuth('student'), async(req,res,next)=>{try{const s=await myStudent(req);return s?ok(res,await studentStatement(s.school_id,s.id)):err(res,'You are not enrolled yet',404);}catch(e){return next(e);}});
studentsRouter.get('/students/me/timetable', requireAuth('student'), async(req,res,next)=>{try{const s=await myStudent(req);return s?ok(res,await studentTimetable(s)):err(res,'You are not enrolled yet',404);}catch(e){return next(e);}});
studentsRouter.get('/students/me/announcements', requireAuth('student'), async(req,res,next)=>{try{const s=await myStudent(req);return s?ok(res,await studentAnnouncements(s)):err(res,'You are not enrolled yet',404);}catch(e){return next(e);}});
studentsRouter.get('/students/me/dashboard', requireAuth('student'), async(req,res,next)=>{
  try {const s=await myStudent(req);if(!s)return err(res,'You are not enrolled yet',404);const row=await getStudent(s.id,s.school_id);
    const [term,statement,results,week,ann]=await Promise.all([
      query('SELECT t.*,ay.name AS year FROM terms t JOIN academic_years ay ON ay.id=t.academic_year_id WHERE t.school_id=$1 AND t.is_current=true LIMIT 1',[s.school_id]),
      studentStatement(s.school_id,s.id),studentResults(s),studentTimetable(s),studentAnnouncements(s,3)]);
    const t=term.rows[0], current=statement.per_term.find((x)=>x.term_id===t?.id),now=new Date(new Date().toLocaleString('en-US',{timeZone:'Africa/Nairobi'}));
    const lesson=(week[now.getDay() || 7]||[]).find((x)=>x.end_time>now.toTimeString().slice(0,5))||null;
    const school=(await query('SELECT id,name,slug,school_type,county,motto,logo_url,primary_color,admissions_open FROM schools WHERE id=$1',[s.school_id])).rows[0];
    const termJson=t?{id:t.id,name:t.name,year:t.year,start_date:t.start_date,end_date:t.end_date,is_current:t.is_current}:null;
    return ok(res,{student:studentJson(row,await guardiansFor(s.id)),school,term:termJson,fee_balance:current?.balance??statement.balance,
      total_balance:statement.balance,latest_result:results[0]||null,next_lesson:lesson,announcements:ann});}
  catch(e){return next(e);}
});
studentsRouter.get('/students', requireAuth(...staffRoles), async(req,res,next)=>{
  try {const {page,perPage,offset}=paginate(req),values=[req.user.school_id],where=['s.school_id=$1'];
    if(teacherRoles.includes(req.user.role)){values.push(req.user.id);where.push(`s.class_id IN (SELECT class_id FROM teacher_assignments WHERE teacher_id=$${values.length} AND school_id=$1)`);}
    for(const [key,col] of [['class_id','s.class_id'],['status','s.status']]) if(req.query[key]){values.push(req.query[key]);where.push(`${col}=$${values.length}`);}
    if(req.query.q){values.push(`%${String(req.query.q).trim()}%`);where.push(`(s.first_name ILIKE $${values.length} OR s.last_name ILIKE $${values.length} OR s.admission_number ILIKE $${values.length})`);}
    const filter=where.join(' AND '),[count,rows]=await Promise.all([query(`SELECT COUNT(*)::int total FROM students s WHERE ${filter}`,values),query(`SELECT s.*,c.name class_name,st.name stream_name FROM students s LEFT JOIN classes c ON c.id=s.class_id LEFT JOIN streams st ON st.id=s.stream_id WHERE ${filter} ORDER BY s.first_name,s.last_name LIMIT $${values.length+1} OFFSET $${values.length+2}`,[...values,perPage,offset])]);
    const guardians=await guardiansForMany(rows.rows.map((s)=>s.id));
    const data=rows.rows.map((s)=>studentJson(s,guardians.get(s.id)||[]));return ok(res,data,200,undefined,{page,per_page:perPage,total:count.rows[0].total,pages:Math.ceil(count.rows[0].total/perPage)});}
  catch(e){return next(e);}
});
studentsRouter.get('/students/:student_id', requireAuth(...staffRoles), async(req,res,next)=>{
  try {const s=await getStudent(req.params.student_id,req.user.school_id);if(!s)return err(res,'Student not found',404);
    if(teacherRoles.includes(req.user.role)&&!(await classIdsForTeacher(req.user)).includes(s.class_id))return err(res,'Student not found',404);
    const data=studentJson(s,await guardiansFor(s.id));if([...ADMIN_ROLES,'bursar'].includes(req.user.role))data.fees=await studentStatement(s.school_id,s.id);if(req.user.role!=='bursar')data.results=await studentResults(s);return ok(res,data);}
  catch(e){return next(e);}
});
studentsRouter.patch('/students/:student_id', requireAuth(...ADMIN_ROLES), async(req,res,next)=>{
  try {const s=await getStudent(req.params.student_id,req.user.school_id);if(!s)return err(res,'Student not found',404);const d=req.body||{};
    if(Object.hasOwn(d,'class_id') && !(await query('SELECT id FROM classes WHERE id=$1 AND school_id=$2',[d.class_id,req.user.school_id])).rowCount)return err(res,'Invalid class',422);
    const classId=Object.hasOwn(d,'class_id')?d.class_id:s.class_id;
    if(d.stream_id && !(await query('SELECT id FROM streams WHERE id=$1 AND school_id=$2 AND class_id=$3',[d.stream_id,req.user.school_id,classId])).rowCount)return err(res,"Stream does not belong to the student's class",422);
    if(Object.hasOwn(d,'status')&&!['active','inactive','transferred','graduated'].includes(d.status))return err(res,'Invalid status',422);
    const edits=[];if(Object.hasOwn(d,'class_id'))edits.push(['class_id',d.class_id],['stream_id',null]);if(Object.hasOwn(d,'stream_id')&&d.stream_id)edits.push(['stream_id',d.stream_id]);if(Object.hasOwn(d,'status'))edits.push(['status',d.status]);
    if(edits.length)await withTransaction(async(c)=>{const vals=edits.map(x=>x[1]);await c.query(`UPDATE students SET ${edits.map(([k],i)=>`${k}=$${i+1}`).join(',')} WHERE id=$${vals.length+1}`,[...vals,s.id]);if(Object.hasOwn(d,'status')&&s.user_id)await c.query('UPDATE users SET is_active=$1 WHERE id=$2',[d.status==='active',s.user_id]);await c.query(`INSERT INTO audit_logs(school_id,user_id,action,entity,entity_id,details,ip_address,created_at) VALUES($1,$2,'student.updated','student',$3,$4,$5,NOW())`,[req.user.school_id,req.user.id,s.id,Object.fromEntries(['class_id','stream_id','status'].filter(k=>Object.hasOwn(d,k)).map(k=>[k,d[k]])),req.ip]);});
    const row=await getStudent(s.id,s.school_id);return ok(res,studentJson(row,await guardiansFor(s.id)));}
  catch(e){return next(e);}
});

function normalizePhone(value){if(typeof value!=='string')return null;let d=value.replace(/[\s\-()]/g,'').replace(/^\+/,'');if(/^0[17]\d{8}$/.test(d))d=`254${d.slice(1)}`;return /^254[17]\d{8}$/.test(d)?`+${d}`:null;}
