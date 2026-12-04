const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');




const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
});

async function init() {
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

  // TEMPORARY
  await pool.query(`
    INSERT INTO users (id, username, email, password_hash)
    VALUES (1, 'demo', 'demo@example.com', 'not-used')
    ON CONFLICT DO NOTHING`);
  
  await pool.query(`
    SELECT setval(pg_get_serial_sequence('users', 'id'), (SELECT MAX(id) FROM users))`);
}

module.exports = { pool, init };