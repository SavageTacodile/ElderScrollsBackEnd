const { pool, init } = require("./db");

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

(async () => {
  await init();
  for (const c of courses) {
    await pool.query(
      `INSERT INTO courses (number, name, description, subject, credits)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (number) DO NOTHING`,
      c,
    );
  }
  console.log("Seeded", courses.length, "courses.");
  await pool.end();
})();
