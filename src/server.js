const express = require('express');
const { pool, init } = require('./db');



const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.body ??= {}; next(); });

const STATUSES = ['want', 'watching', 'watched'];
const q = (text, params) => pool.query(text, params);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);




function auth(req, _res, next) {
  req.user = { id: 1, username: 'demo' };
  next();
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

// ---------- catalog ----------
app.get('/api/items', wrap(async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.q) { params.push(`%${req.query.q}%`); where.push(`i.title ILIKE $${params.length}`); }
  if (req.query.genre) {
    params.push(req.query.genre);
    where.push(`EXISTS (SELECT 1 FROM item_genres ig JOIN genres g ON g.id = ig.genre_id
                        WHERE ig.item_id = i.id AND g.name = $${params.length})`);
  }
  const { rows } = await q(`
    SELECT i.*, STRING_AGG(g.name, ', ') AS genres
    FROM items i
    LEFT JOIN item_genres ig ON ig.item_id = i.id
    LEFT JOIN genres g ON g.id = ig.genre_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    GROUP BY i.id ORDER BY i.title LIMIT 50`, params);
  res.json(rows);
}));



app.post('/api/items', auth, wrap(async (req, res) => {
  const { title, year, description, cover_url, external_api_id, genres = [] } = req.body;
  if (!title) return res.status(400).json({ error: 'title required' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO items (title, year, description, cover_url, external_api_id)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [title, year ?? null, description ?? null, cover_url ?? null, external_api_id ?? null]);
    for (const name of genres) {
      const g = await client.query(
        `INSERT INTO genres (name) VALUES ($1)
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [name]);
      await client.query(
        'INSERT INTO item_genres (item_id, genre_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [rows[0].id, g.rows[0].id]);
    }
    await client.query('COMMIT');
    res.status(201).json({ id: rows[0].id });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

app.get('/api/genres', wrap(async (_req, res) =>
  res.json((await q('SELECT * FROM genres ORDER BY name')).rows)));



app.get('/api/library', auth, wrap(async (req, res) => {
  const { status, genre, sort = 'title' } = req.query;
  const sortMap = {
    title: 'i.title ASC',
    year: 'i.year DESC NULLS LAST',
    rating: 'e.rating DESC NULLS LAST',
    finished: 'e.finished_at DESC NULLS LAST',
  };
  const params = [req.user.id];
  const where = ['e.user_id = $1'];
  if (STATUSES.includes(status)) { params.push(status); where.push(`e.status = $${params.length}`); }
  if (genre) {
    params.push(genre);
    where.push(`EXISTS (SELECT 1 FROM item_genres ig JOIN genres g ON g.id = ig.genre_id
                        WHERE ig.item_id = i.id AND g.name = $${params.length})`);
  }
  const { rows } = await q(`
    SELECT e.id AS entry_id, e.status, e.rating, e.started_at, e.finished_at,
           i.id AS item_id, i.title, i.year, i.cover_url,
           STRING_AGG(g.name, ', ') AS genres
    FROM library_entries e
    JOIN items i ON i.id = e.item_id
    LEFT JOIN item_genres ig ON ig.item_id = i.id
    LEFT JOIN genres g ON g.id = ig.genre_id
    WHERE ${where.join(' AND ')}
    GROUP BY e.id, i.id
    ORDER BY ${sortMap[sort] || sortMap.title}`, params);
  res.json(rows);
}));




app.post('/api/library', auth, wrap(async (req, res) => {
  const { item_id, status = 'want' } = req.body;
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'invalid status' });
  const item = await q('SELECT 1 FROM items WHERE id = $1', [item_id]);
  if (!item.rowCount) return res.status(404).json({ error: 'Item not found' });
  const { rows } = await q(
    'INSERT INTO library_entries (user_id, item_id, status) VALUES ($1,$2,$3) RETURNING id AS entry_id',
    [req.user.id, item_id, status]);
  res.status(201).json(rows[0]);
}));



app.patch('/api/library/:id', auth, wrap(async (req, res) => {
  const { status, rating, started_at, finished_at } = req.body;
  if (status !== undefined && !STATUSES.includes(status))
    return res.status(400).json({ error: 'invalid status' });
  if (rating != null && !(Number.isInteger(rating) && rating >= 1 && rating <= 10))
    return res.status(400).json({ error: 'rating must be an integer 1-10' });
  const r = await q(`
    UPDATE library_entries SET
      status = COALESCE($1, status),
      rating = COALESCE($2, rating),
      started_at = COALESCE($3, started_at),
      finished_at = COALESCE($4, finished_at)
    WHERE id = $5 AND user_id = $6`,
    [status ?? null, rating ?? null, started_at ?? null, finished_at ?? null,
     req.params.id, req.user.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Entry not found' });
  res.json({ ok: true });
}));

app.delete('/api/library/:id', auth, wrap(async (req, res) => {
  const r = await q('DELETE FROM library_entries WHERE id = $1 AND user_id = $2',
    [req.params.id, req.user.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Entry not found' });
  res.status(204).end();
}));




app.get('/api/items/:id/reviews', wrap(async (req, res) => {
  const { rows } = await q(`
    SELECT r.id, r.body, r.created_at, u.username
    FROM reviews r JOIN users u ON u.id = r.user_id
    WHERE r.item_id = $1 ORDER BY r.created_at DESC`, [req.params.id]);
  res.json(rows);
}));

app.put('/api/items/:id/reviews', auth, wrap(async (req, res) => {
  if (!req.body.body) return res.status(400).json({ error: 'body required' });
  await q(`INSERT INTO reviews (user_id, item_id, body) VALUES ($1,$2,$3)
           ON CONFLICT (user_id, item_id) DO UPDATE SET body = EXCLUDED.body`,
    [req.user.id, req.params.id, req.body.body]);
  res.json({ ok: true });
}));

app.delete('/api/items/:id/reviews', auth, wrap(async (req, res) => {
  await q('DELETE FROM reviews WHERE user_id = $1 AND item_id = $2', [req.user.id, req.params.id]);
  res.status(204).end();
}));




app.get('/api/stats', auth, wrap(async (req, res) => {
  const uid = [req.user.id];
  const [byStatus, byGenre, watchedPerMonth] = await Promise.all([
    q(`SELECT status, COUNT(*)::int AS count FROM library_entries
       WHERE user_id = $1 GROUP BY status`, uid),
    q(`SELECT g.name, COUNT(*)::int AS count, ROUND(AVG(e.rating), 1) AS avg_rating
       FROM library_entries e
       JOIN item_genres ig ON ig.item_id = e.item_id
       JOIN genres g ON g.id = ig.genre_id
       WHERE e.user_id = $1 GROUP BY g.id ORDER BY count DESC`, uid),
    q(`SELECT to_char(finished_at, 'YYYY-MM') AS month, COUNT(*)::int AS count
       FROM library_entries WHERE user_id = $1 AND finished_at IS NOT NULL
       GROUP BY month ORDER BY month`, uid),
  ]);
  res.json({ byStatus: byStatus.rows, byGenre: byGenre.rows, watchedPerMonth: watchedPerMonth.rows });
}));





app.use((err, _req, res, _next) => {
  if (err.code === '23505') return res.status(409).json({ error: 'Already exists' });
  if (err.code === '23503') return res.status(400).json({ error: 'Related record missing or in use' });
  if (err.code === '22P02') return res.status(400).json({ error: 'Invalid id' });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

const PORT = process.env.PORT || 3000;
init()
  .then(() => app.listen(PORT, () => console.log(`API on port ${PORT}`)))
  .catch((e) => { console.error('DB init failed', e); process.exit(1); });