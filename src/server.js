const express = require('express');
const { pool, init } = require('./db');

const app = express();
app.use(express.json());
// Express 5 leaves req.body undefined when a request has no body
app.use((req, _res, next) => { req.body ??= {}; next(); });

const q = (text, params) => pool.query(text, params);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const ENROLL_STATUSES = ['enrolled', 'dropped', 'completed'];

// Partial UPDATE: only whitelisted fields that were actually sent
async function patch(table, id, body, fields, res) {
  const sets = [];
  const params = [];
  for (const f of fields) {
    if (body[f] !== undefined) { params.push(body[f]); sets.push(`${f} = $${params.length}`); }
  }
  if (!sets.length) return res.status(400).json({ error: 'No valid fields to update' });
  params.push(id);
  const r = await q(
    `UPDATE ${table} SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`, params);
  if (!r.rowCount) return res.status(404).json({ error: 'Not found' });
  res.json(r.rows[0]);
}

async function remove(table, id, res) {
  const r = await q(`DELETE FROM ${table} WHERE id = $1`, [id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Not found' });
  res.status(204).end();
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

// ---------- departments ----------
app.get('/api/departments', wrap(async (_req, res) => {
  const { rows } = await q(`
    SELECT d.*, COUNT(c.id)::int AS course_count
    FROM departments d LEFT JOIN courses c ON c.department_id = d.id
    GROUP BY d.id ORDER BY d.name`);
  res.json(rows);
}));

app.post('/api/departments', wrap(async (req, res) => {
  const { name, code } = req.body;
  if (!name || !code) return res.status(400).json({ error: 'name and code required' });
  const { rows } = await q(
    'INSERT INTO departments (name, code) VALUES ($1, $2) RETURNING *', [name, code]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/departments/:id', wrap((req, res) =>
  patch('departments', req.params.id, req.body, ['name', 'code'], res)));
app.delete('/api/departments/:id', wrap((req, res) => remove('departments', req.params.id, res)));

// ---------- teachers ----------
app.get('/api/teachers', wrap(async (_req, res) => {
  const { rows } = await q(`
    SELECT t.*, d.name AS department, COUNT(c.id)::int AS course_count
    FROM teachers t
    LEFT JOIN departments d ON d.id = t.department_id
    LEFT JOIN courses c ON c.teacher_id = t.id
    GROUP BY t.id, d.name ORDER BY t.name`);
  res.json(rows);
}));

app.get('/api/teachers/:id', wrap(async (req, res) => {
  const t = await q(`
    SELECT t.*, d.name AS department FROM teachers t
    LEFT JOIN departments d ON d.id = t.department_id WHERE t.id = $1`, [req.params.id]);
  if (!t.rowCount) return res.status(404).json({ error: 'Teacher not found' });
  const courses = await q(
    'SELECT id, code, title, semester FROM courses WHERE teacher_id = $1 ORDER BY code',
    [req.params.id]);
  res.json({ ...t.rows[0], courses: courses.rows });
}));

app.post('/api/teachers', wrap(async (req, res) => {
  const { name, email, department_id } = req.body;
  if (!name || !email) return res.status(400).json({ error: 'name and email required' });
  const { rows } = await q(
    'INSERT INTO teachers (name, email, department_id) VALUES ($1,$2,$3) RETURNING *',
    [name, email, department_id ?? null]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/teachers/:id', wrap((req, res) =>
  patch('teachers', req.params.id, req.body, ['name', 'email', 'department_id'], res)));
app.delete('/api/teachers/:id', wrap((req, res) => remove('teachers', req.params.id, res)));

// ---------- students ----------
app.get('/api/students', wrap(async (req, res) => {
  const params = [];
  let where = '';
  if (req.query.q) {
    params.push(`%${req.query.q}%`);
    where = 'WHERE s.name ILIKE $1 OR s.email ILIKE $1';
  }
  const { rows } = await q(`
    SELECT s.*, COUNT(e.id) FILTER (WHERE e.status = 'enrolled')::int AS enrolled_courses
    FROM students s LEFT JOIN enrollments e ON e.student_id = s.id
    ${where} GROUP BY s.id ORDER BY s.name LIMIT 100`, params);
  res.json(rows);
}));

app.get('/api/students/:id', wrap(async (req, res) => {
  const s = await q('SELECT * FROM students WHERE id = $1', [req.params.id]);
  if (!s.rowCount) return res.status(404).json({ error: 'Student not found' });
  const courses = await q(`
    SELECT e.id AS enrollment_id, e.status, e.grade, c.id AS course_id,
           c.code, c.title, c.credits, t.name AS teacher
    FROM enrollments e
    JOIN courses c ON c.id = e.course_id
    LEFT JOIN teachers t ON t.id = c.teacher_id
    WHERE e.student_id = $1 ORDER BY c.code`, [req.params.id]);
  res.json({ ...s.rows[0], courses: courses.rows });
}));

app.post('/api/students', wrap(async (req, res) => {
  const { name, email, major, class_year } = req.body;
  if (!name || !email) return res.status(400).json({ error: 'name and email required' });
  const { rows } = await q(
    'INSERT INTO students (name, email, major, class_year) VALUES ($1,$2,$3,$4) RETURNING *',
    [name, email, major ?? null, class_year ?? null]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/students/:id', wrap((req, res) =>
  patch('students', req.params.id, req.body, ['name', 'email', 'major', 'class_year'], res)));
app.delete('/api/students/:id', wrap((req, res) => remove('students', req.params.id, res)));

// ---------- courses ----------
app.get('/api/courses', wrap(async (req, res) => {
  const { q: search, department_id, teacher_id, semester, open, sort = 'code' } = req.query;
  const params = [];
  const where = [];
  if (search) {
    params.push(`%${search}%`);
    where.push(`(c.title ILIKE $${params.length} OR c.code ILIKE $${params.length})`);
  }
  if (department_id) { params.push(department_id); where.push(`c.department_id = $${params.length}`); }
  if (teacher_id)    { params.push(teacher_id);    where.push(`c.teacher_id = $${params.length}`); }
  if (semester)      { params.push(semester);      where.push(`c.semester = $${params.length}`); }
  const sortMap = { code: 'c.code', title: 'c.title', credits: 'c.credits DESC' };
  const having = open === 'true'
    ? "HAVING COUNT(e.id) FILTER (WHERE e.status = 'enrolled') < c.capacity" : '';

  const { rows } = await q(`
    SELECT c.*, d.name AS department, t.name AS teacher,
           COUNT(e.id) FILTER (WHERE e.status = 'enrolled')::int AS enrolled
    FROM courses c
    JOIN departments d ON d.id = c.department_id
    LEFT JOIN teachers t ON t.id = c.teacher_id
    LEFT JOIN enrollments e ON e.course_id = c.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    GROUP BY c.id, d.name, t.name
    ${having}
    ORDER BY ${sortMap[sort] || sortMap.code}`, params);
  res.json(rows);
}));

app.get('/api/courses/:id', wrap(async (req, res) => {
  const c = await q(`
    SELECT c.*, d.name AS department, t.name AS teacher
    FROM courses c
    JOIN departments d ON d.id = c.department_id
    LEFT JOIN teachers t ON t.id = c.teacher_id
    WHERE c.id = $1`, [req.params.id]);
  if (!c.rowCount) return res.status(404).json({ error: 'Course not found' });
  const roster = await q(`
    SELECT e.id AS enrollment_id, e.status, e.grade, s.id AS student_id, s.name, s.email
    FROM enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.course_id = $1 ORDER BY s.name`, [req.params.id]);
  res.json({ ...c.rows[0], roster: roster.rows });
}));

app.post('/api/courses', wrap(async (req, res) => {
  const { code, title, description, credits, capacity, semester, department_id, teacher_id } = req.body;
  if (!code || !title || !department_id)
    return res.status(400).json({ error: 'code, title, and department_id required' });
  const { rows } = await q(`
    INSERT INTO courses (code, title, description, credits, capacity, semester, department_id, teacher_id)
    VALUES ($1,$2,$3,COALESCE($4,3),COALESCE($5,30),$6,$7,$8) RETURNING *`,
    [code, title, description ?? null, credits ?? null, capacity ?? null,
     semester ?? null, department_id, teacher_id ?? null]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/courses/:id', wrap((req, res) =>
  patch('courses', req.params.id, req.body,
    ['code', 'title', 'description', 'credits', 'capacity', 'semester', 'department_id', 'teacher_id'],
    res)));
app.delete('/api/courses/:id', wrap((req, res) => remove('courses', req.params.id, res)));

// ---------- enrollments ----------
app.post('/api/enrollments', wrap(async (req, res) => {
  const { student_id, course_id } = req.body;
  if (!student_id || !course_id)
    return res.status(400).json({ error: 'student_id and course_id required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock the course row so two simultaneous requests can't both take the last seat
    const course = await client.query('SELECT capacity FROM courses WHERE id = $1 FOR UPDATE', [course_id]);
    if (!course.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Course not found' });
    }
    const count = await client.query(
      "SELECT COUNT(*)::int AS n FROM enrollments WHERE course_id = $1 AND status = 'enrolled'",
      [course_id]);
    if (count.rows[0].n >= course.rows[0].capacity) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Course is full' });
    }
    // New enrollment, or re-enroll if the student had previously dropped
    const ins = await client.query(`
      INSERT INTO enrollments (student_id, course_id) VALUES ($1, $2)
      ON CONFLICT (student_id, course_id)
      DO UPDATE SET status = 'enrolled', grade = NULL
        WHERE enrollments.status = 'dropped'
      RETURNING *`, [student_id, course_id]);
    if (!ins.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Student is already enrolled in this course' });
    }
    await client.query('COMMIT');
    res.status(201).json(ins.rows[0]);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

app.patch('/api/enrollments/:id', wrap(async (req, res) => {
  if (req.body.status !== undefined && !ENROLL_STATUSES.includes(req.body.status))
    return res.status(400).json({ error: 'status must be enrolled, dropped, or completed' });
  return patch('enrollments', req.params.id, req.body, ['status', 'grade'], res);
}));

app.delete('/api/enrollments/:id', wrap((req, res) => remove('enrollments', req.params.id, res)));

// ---------- stats ----------
app.get('/api/stats', wrap(async (_req, res) => {
  const [perDepartment, busiestCourses, teacherLoad] = await Promise.all([
    q(`SELECT d.name, d.code, COUNT(c.id)::int AS courses
       FROM departments d LEFT JOIN courses c ON c.department_id = d.id
       GROUP BY d.id ORDER BY courses DESC`),
    q(`SELECT c.code, c.title, c.capacity,
              COUNT(e.id) FILTER (WHERE e.status = 'enrolled')::int AS enrolled
       FROM courses c LEFT JOIN enrollments e ON e.course_id = c.id
       GROUP BY c.id ORDER BY enrolled DESC LIMIT 10`),
    q(`SELECT t.name, COUNT(DISTINCT c.id)::int AS courses,
              COUNT(e.id) FILTER (WHERE e.status = 'enrolled')::int AS students
       FROM teachers t
       LEFT JOIN courses c ON c.teacher_id = t.id
       LEFT JOIN enrollments e ON e.course_id = c.id
       GROUP BY t.id ORDER BY students DESC`),
  ]);
  res.json({
    perDepartment: perDepartment.rows,
    busiestCourses: busiestCourses.rows,
    teacherLoad: teacherLoad.rows,
  });
}));

// ---------- errors ----------
app.use((err, _req, res, _next) => {
  if (err.code === '23505') return res.status(409).json({ error: 'Already exists (duplicate value)' });
  if (err.code === '23503') return res.status(409).json({ error: 'Related record missing, or still in use' });
  if (err.code === '23514') return res.status(400).json({ error: 'Value out of allowed range' });
  if (err.code === '22P02') return res.status(400).json({ error: 'Invalid id or value' });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

const PORT = process.env.PORT || 3000;
init()
  .then(() => app.listen(PORT, () => console.log(`API on port ${PORT}`)))
  .catch((e) => { console.error('DB init failed', e); process.exit(1); });