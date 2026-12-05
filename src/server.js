const express = require("express");
const { pool, init } = require("./db");

const app = express();

const ALLOWED_ORIGINS = [
  "https://savagetacodile.github.io",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
    res.set(
      "Access-Control-Allow-Methods",
      "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    );
    res.set("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.json());
app.use((req, _res, next) => {
  req.body ??= {};
  next();
});

const q = (text, params) => pool.query(text, params);
const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

const normalize = (b) => ({
  number: String(b.number ?? "").trim(),
  name: String(b.name ?? "").trim(),
  description: String(b.description ?? "").trim(),
  subject: String(b.subject ?? "").trim(),
  credits: Number(b.credits),
});

function validate(c) {
  if (!c.number || !c.name || !c.subject)
    return "number, name, and subject are required";
  if (!Number.isInteger(c.credits) || c.credits < 1 || c.credits > 12)
    return "credits must be a whole number from 1 to 12";
  return null;
}

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

app.get(
  "/api/courses",
  wrap(async (req, res) => {
    const params = [];
    const where = [];
    if (req.query.q) {
      params.push(`%${req.query.q}%`);
      where.push(`(name ILIKE $${params.length} OR number ILIKE $${params.length}
                 OR description ILIKE $${params.length})`);
    }
    if (req.query.subject) {
      params.push(req.query.subject);
      where.push(`subject = $${params.length}`);
    }
    const { rows } = await q(
      `SELECT * FROM courses ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY number`,
      params,
    );
    res.json(rows);
  }),
);

app.get(
  "/api/courses/:id",
  wrap(async (req, res) => {
    const { rows } = await q("SELECT * FROM courses WHERE id = $1", [
      req.params.id,
    ]);
    if (!rows.length)
      return res.status(404).json({ error: "Course not found" });
    res.json(rows[0]);
  }),
);

app.post(
  "/api/courses",
  wrap(async (req, res) => {
    const c = normalize(req.body);
    const err = validate(c);
    if (err) return res.status(400).json({ error: err });
    const { rows } = await q(
      `INSERT INTO courses (number, name, description, subject, credits)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [c.number, c.name, c.description, c.subject, c.credits],
    );
    res.status(201).json(rows[0]);
  }),
);

const update = wrap(async (req, res) => {
  const existing = await q("SELECT * FROM courses WHERE id = $1", [
    req.params.id,
  ]);
  if (!existing.rows.length)
    return res.status(404).json({ error: "Course not found" });
  const c = normalize({ ...existing.rows[0], ...req.body });
  const err = validate(c);
  if (err) return res.status(400).json({ error: err });
  const { rows } = await q(
    `UPDATE courses SET number=$1, name=$2, description=$3, subject=$4, credits=$5
     WHERE id=$6 RETURNING *`,
    [c.number, c.name, c.description, c.subject, c.credits, req.params.id],
  );
  res.json(rows[0]);
});
app.put("/api/courses/:id", update);
app.patch("/api/courses/:id", update);

//Delete
app.delete(
  "/api/courses/:id",
  wrap(async (req, res) => {
    const r = await q("DELETE FROM courses WHERE id = $1", [req.params.id]);
    if (!r.rowCount) return res.status(404).json({ error: "Course not found" });
    res.status(204).end();
  }),
);

const studentId = (req) => (req.user && req.user.id) || "demo-student";

app.get(
  "/api/schedule",
  wrap(async (req, res) => {
    const { rows } = await q(
      `SELECT c.* FROM courses c
     JOIN enrollments e ON e.course_id = c.id
     WHERE e.student_id = $1
     ORDER BY c.number`,
      [studentID(req)],
    );
    res.json(rows);
  }),
);

app.post(
  "/api/schedule",
  wrap(async (req, res) => {
    const courseId = Number(req.body.courseId);
    if (!Number.isInteger(courseId))
      return res.status(400).json({ error: "courseId is required" });
    const found = await q("SELECT 1 FROM courses WHERE id = $1", [courseId]);
    if (!found.rows.length)
      return res.status(404).json({ error: "Course not found" });
    await q(
      `INSERT INTO enrollments (student_id, course_id)
     VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [studentId(req), courseId],
    );
    res.status(201).json({ ok: true });
  }),
);

app.delete(
  "/api/schedule/:courseId",
  wrap(async (req, res) => {
    await q(
      "DELETE FROM enrollments WHERE student_id = $1 AND course_id = $2",
      [studentId(req), req.params.courseId],
    );
    res.status(204).end();
  }),
);

//Errors
app.use((err, _req, res, _next) => {
  if (err.code === "23505")
    return res
      .status(409)
      .json({ error: "A course with that number already exists" });
  if (err.code === "22P02")
    return res.status(400).json({ error: "Invalid id" });
  console.error(err);
  res.status(500).json({ error: "Server error" });
});

const PORT = process.env.PORT || 3000;
init()
  .then(() => app.listen(PORT, () => console.log(`API on port ${PORT}`)))
  .catch((e) => {
    console.error("DB init failed", e);
    process.exit(1);
  });
