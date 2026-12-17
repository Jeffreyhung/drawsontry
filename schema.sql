CREATE TABLE IF NOT EXISTS drawings (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  strokes TEXT    NOT NULL,           -- JSON, validated and re-scored by the Worker
  score   INTEGER NOT NULL,
  t       INTEGER NOT NULL,           -- ms since epoch
  ip_hash TEXT,                       -- salted hash, cleared after 7 days
  digest  TEXT    NOT NULL UNIQUE,    -- blocks identical re-submissions
  reports INTEGER NOT NULL DEFAULT 0,
  hidden  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_drawings_recent ON drawings (hidden, t DESC);
CREATE INDEX IF NOT EXISTS idx_drawings_top    ON drawings (hidden, score DESC, t DESC);
CREATE INDEX IF NOT EXISTS idx_drawings_ip     ON drawings (ip_hash, t);
CREATE INDEX IF NOT EXISTS idx_drawings_t      ON drawings (t);

CREATE TABLE IF NOT EXISTS reports (
  drawing_id INTEGER NOT NULL,
  ip_hash    TEXT    NOT NULL,
  t          INTEGER NOT NULL,
  PRIMARY KEY (drawing_id, ip_hash)
);
CREATE INDEX IF NOT EXISTS idx_reports_ip ON reports (ip_hash, t);
