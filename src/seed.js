const bcrypt = require("bcryptjs");
const { pool, init } = require("./db");

const demoUsers = [
  ["teacher1", "teacher123", "teacher"],
  ["teacher2", "teacher123", "teacher"],
  ["student1", "student123", "student"],
  ["student2", "student123", "student"],
];

const courses = [
  [
    "SDEV101",
    "Intro to Programming",
    "Learn the basics of programming.",
    "Software Development",
    3,
  ],
  [
    "SDEV255",
    "Web Application Development",
    "Build full-stack web applications.",
    "Software Development",
    3,
  ],
  [
    "MATH150",
    "Calculus I",
    "Limits, derivatives, and integrals.",
    "Mathematics",
    4,
  ],
  ["ENG110", "College Writing", "Essays and research writing.", "English", 3],
  ["HIST120", "World History", "A survey of world history.", "History", 3],
];

/**
 * Seed default demo users and sample courses into the database idempotently.
 */
async function seed() {
  await init();

  const userIds = {};
  for (const [username, password, role] of demoUsers) {
    const hash = await bcrypt.hash(password, 10);
    await pool.query(
      `INSERT INTO users (username, password_hash, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (username) DO NOTHING`,
      [username, hash, role],
    );
    const { rows } = await pool.query(
      "SELECT id FROM users WHERE username = $1",
      [username],
    );
    userIds[username] = rows[0].id;
  }

  for (const [number, name, description, subject, credits] of courses) {
    await pool.query(
      `INSERT INTO courses (number, name, description, subject, credits, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (number) DO UPDATE
         SET created_by = COALESCE(courses.created_by, EXCLUDED.created_by)`,
      [number, name, description, subject, credits, userIds.teacher1],
    );
  }

  console.log("Seeded", demoUsers.length, "demo users and", courses.length, "courses.");
  console.log("Demo credentials:");
  console.log("  Teachers: teacher1 / teacher123, teacher2 / teacher123");
  console.log("  Students: student1 / student123, student2 / student123");
  await pool.end();
}

seed().catch((err) => {
  console.error("Seed failed", err);
  process.exit(1);
});
