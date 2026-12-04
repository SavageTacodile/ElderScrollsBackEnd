CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS items (
  id              SERIAL PRIMARY KEY,
  title           TEXT NOT NULL,
  year            INTEGER,
  description     TEXT,
  cover_url       TEXT,
  external_api_id TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS genres (
  id   SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS item_genres (
  item_id  INTEGER NOT NULL REFERENCES items(id)  ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id, genre_id)
);

CREATE TABLE IF NOT EXISTS library_entries (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  status      TEXT NOT NULL DEFAULT 'want' CHECK (status IN ('want','watching','watched')),
  rating      INTEGER CHECK (rating BETWEEN 1 AND 10),
  started_at  DATE,
  finished_at DATE,
  UNIQUE (user_id, item_id)
);

CREATE TABLE IF NOT EXISTS reviews (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id    INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_entries_user ON library_entries(user_id);
CREATE INDEX IF NOT EXISTS idx_items_title  ON items(title);