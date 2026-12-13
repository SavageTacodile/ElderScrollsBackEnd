require("./env");
const express = require("express");
const bcrypt = require("bcryptjs");
const { pool, init } = require("./db");
const { signToken, requireAuth, requireRole } = require("./auth");

const app = express();

const ALLOWED_ORIGINS = new Set([
  "https://savagetacodile.github.io",
  ...(process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : []),
]);

/**
 * Determine whether an incoming request origin is permitted for CORS.
 */
function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (isAllowedOrigin(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
    res.set(
      "Access-Control-Allow-Methods",
      "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    );
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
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

/**
 * Normalize incoming course fields before validation and persistence.
 */
const normalize = (b) => ({
  number: String(b.number ?? "").trim(),
  name: String(b.name ?? "").trim(),
  description: String(b.description ?? "").trim(),
  subject: String(b.subject ?? "").trim(),
  credits: Number(b.credits),
});

/**
 * Validate course fields and return an error message or null when valid.
 */
function validate(c) {
  if (!c.number || !c.name || !c.subject)
    return "number, name, and subject are required";
  if (!Number.isInteger(c.credits) || c.credits < 1 || c.credits > 12)
    return "credits must be a whole number from 1 to 12";
  return null;
}

/**
 * Normalize a username string by trimming whitespace and lowercasing.
 */
function normalizeUsername(raw) {
  return String(raw ?? "")
    .trim()
    .toLowerCase();
}

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

// Auth routes
app.post(
  "/api/auth/register",
  wrap(async (req, res) => {
    const username = normalizeUsername(req.body.username);
    const password =
      typeof req.body.password === "string" ? req.body.password : "";
    const role = String(req.body.role ?? "").trim();

    if (
      username.length < 3 ||
      username.length > 32 ||
      !/^[a-z0-9._-]+$/.test(username)
    ) {
      return res.status(400).json({
        error:
          "Username must be 3-32 characters using letters, numbers, '.', '_', or '-'",
      });
    }
    if (password.length < 6) {
      return res
        .status(400)
        .json({ error: "Password must be at least 6 characters" });
    }
    if (role !== "student" && role !== "teacher") {
      return res
        .status(400)
        .json({ error: "Role must be either 'student' or 'teacher'" });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const { rows } = await q(
      `INSERT INTO users (username, password_hash, role)
       VALUES ($1, $2, $3)
       RETURNING id, username, role`,
      [username, passwordHash, role],
    );

    const user = rows[0];
    res.status(201).json({ token: signToken(user), user });
  }),
);

app.post(
  "/api/auth/login",
  wrap(async (req, res) => {
    const username = normalizeUsername(req.body.username);
    const password =
      typeof req.body.password === "string" ? req.body.password : "";
    const requestedRole = req.body.role ? String(req.body.role).trim() : null;

    if (!username || !password) {
      return res
        .status(400)
        .json({ error: "Username and password are required" });
    }

    const { rows } = await q(
      "SELECT id, username, password_hash, role FROM users WHERE username = $1",
      [username],
    );
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Invalid username or password" });
    }

    // Enforce matching role when the client specifies which portal role was selected.
    if (
      (requestedRole === "student" || requestedRole === "teacher") &&
      user.role !== requestedRole
    ) {
      return res.status(403).json({
        error: `This account is registered as a ${user.role}. Please log in as a ${user.role}.`,
      });
    }

    const safeUser = { id: user.id, username: user.username, role: user.role };
    res.json({ token: signToken(safeUser), user: safeUser });
  }),
);

app.get(
  "/api/auth/me",
  requireAuth,
  wrap(async (req, res) => {
    const { rows } = await q(
      "SELECT id, username, role FROM users WHERE id = $1",
      [req.user.id],
    );
    if (!rows.length) {
      return res.status(401).json({ error: "User no longer exists" });
    }
    res.json({ user: rows[0] });
  }),
);

// Course routes (public reads, teacher-only writes)
app.get(
  "/api/courses",
  wrap(async (req, res) => {
    const params = [];
    const where = [];
    if (req.query.q) {
      params.push(`%${req.query.q}%`);
      where.push(`(c.name ILIKE $${params.length} OR c.number ILIKE $${params.length}
                 OR c.description ILIKE $${params.length})`);
    }
    if (req.query.subject) {
      params.push(req.query.subject);
      where.push(`c.subject = $${params.length}`);
    }
    const { rows } = await q(
      `SELECT c.*, u.username AS created_by_username
       FROM courses c
       LEFT JOIN users u ON u.id = c.created_by
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY c.number`,
      params,
    );
    res.json(rows);
  }),
);

app.get(
  "/api/courses/:id",
  wrap(async (req, res) => {
    const { rows } = await q(
      `SELECT c.*, u.username AS created_by_username
       FROM courses c
       LEFT JOIN users u ON u.id = c.created_by
       WHERE c.id = $1`,
      [req.params.id],
    );
    if (!rows.length)
      return res.status(404).json({ error: "Course not found" });
    res.json(rows[0]);
  }),
);

app.post(
  "/api/courses",
  requireAuth,
  requireRole("teacher"),
  wrap(async (req, res) => {
    const c = normalize(req.body);
    const err = validate(c);
    if (err) return res.status(400).json({ error: err });
    const { rows } = await q(
      `INSERT INTO courses (number, name, description, subject, credits, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [c.number, c.name, c.description, c.subject, c.credits, req.user.id],
    );
    res.status(201).json({ ...rows[0], created_by_username: req.user.username });
  }),
);

/**
 * Shared handler for PUT and PATCH course updates (teacher-only).
 */
const update = wrap(async (req, res) => {
  const existing = await q("SELECT * FROM courses WHERE id = $1", [
    req.params.id,
  ]);
  if (!existing.rows.length)
    return res.status(404).json({ error: "Course not found" });
  const c = normalize({ ...existing.rows[0], ...req.body });
  const err = validate(c);
  if (err) return res.status(400).json({ error: err });
  await q(
    `UPDATE courses SET number=$1, name=$2, description=$3, subject=$4, credits=$5
     WHERE id=$6`,
    [c.number, c.name, c.description, c.subject, c.credits, req.params.id],
  );
  const { rows } = await q(
    `SELECT c.*, u.username AS created_by_username
     FROM courses c
     LEFT JOIN users u ON u.id = c.created_by
     WHERE c.id = $1`,
    [req.params.id],
  );
  res.json(rows[0]);
});
app.put("/api/courses/:id", requireAuth, requireRole("teacher"), update);
app.patch("/api/courses/:id", requireAuth, requireRole("teacher"), update);

// Delete (teacher-only, restricted to course creator when created_by is recorded)
app.delete(
  "/api/courses/:id",
  requireAuth,
  requireRole("teacher"),
  wrap(async (req, res) => {
    const existing = await q(
      "SELECT id, created_by FROM courses WHERE id = $1",
      [req.params.id],
    );
    if (!existing.rows.length) {
      return res.status(404).json({ error: "Course not found" });
    }
    const course = existing.rows[0];
    if (
      course.created_by !== null &&
      Number(course.created_by) !== Number(req.user.id)
    ) {
      return res
        .status(403)
        .json({ error: "You can only delete courses you created" });
    }

    await q("DELETE FROM courses WHERE id = $1", [req.params.id]);
    res.status(204).end();
  }),
);

// Student schedule routes (authenticated student-only, scoped by logged-in user id)
const studentId = (req) => String(req.user.id);

app.get(
  "/api/schedule",
  requireAuth,
  requireRole("student"),
  wrap(async (req, res) => {
    const { rows } = await q(
      `SELECT c.*, u.username AS created_by_username
       FROM courses c
       JOIN enrollments e ON e.course_id = c.id
       LEFT JOIN users u ON u.id = c.created_by
       WHERE e.student_id = $1
       ORDER BY c.number`,
      [studentId(req)],
    );
    res.json(rows);
  }),
);

app.post(
  "/api/schedule",
  requireAuth,
  requireRole("student"),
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
  requireAuth,
  requireRole("student"),
  wrap(async (req, res) => {
    await q(
      "DELETE FROM enrollments WHERE student_id = $1 AND course_id = $2",
      [studentId(req), req.params.courseId],
    );
    res.status(204).end();
  }),
);

// Error handler
app.use((err, _req, res, _next) => {
  if (err.code === "23505") {
    if (String(err.constraint ?? "").includes("users")) {
      return res.status(409).json({ error: "Username is already taken" });
    }
    return res
      .status(409)
      .json({ error: "A course with that number already exists" });
  }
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
