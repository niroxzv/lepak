-- Shared rate-limit counters. The in-memory limiter counts per isolate only, so in production a burst spread
-- over many isolates slips past it. These rows are shared by every isolate. One row per key, minute windows.
CREATE TABLE rate_limits (
  k    TEXT PRIMARY KEY,
  win  INTEGER NOT NULL,   -- minute number (epoch ms / 60000)
  n    INTEGER NOT NULL
) WITHOUT ROWID;
