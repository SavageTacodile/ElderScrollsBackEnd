const { pool } = require("./db");

(async () => {
  await pool.query(`
    DROP TABLE IF EXISTS enrollments, courses, students, teachers, departments,
                         reviews, library_entries, item_genres, genres, items, users CASCADE`);
  console.log("All old tables dropped.");
  await pool.end();
})();
