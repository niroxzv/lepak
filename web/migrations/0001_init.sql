-- Lepak accounts, groups (rooms), guest links and friends. Times are epoch milliseconds.
-- Apply: wrangler d1 migrations apply lepak-db --local   (from web/)

CREATE TABLE users (
  id          TEXT PRIMARY KEY,              -- random 10-char base62
  google_sub  TEXT NOT NULL UNIQUE,          -- Google account id ("sub" claim)
  email       TEXT NOT NULL,                 -- only ever shown to the user themself
  name        TEXT NOT NULL,
  picture     TEXT,
  friend_code TEXT UNIQUE,                   -- random 12-char base62, created lazily
  home_label  TEXT,
  home_lat    REAL,
  home_lon    REAL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,               -- SHA-256 (hex) of the cookie token; the token itself is never stored
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expires ON sessions(expires_at);

CREATE TABLE groups (
  id         TEXT PRIMARY KEY,               -- random 10-char base62
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  kinds      TEXT NOT NULL,                  -- JSON array of venue categories
  guest_code TEXT NOT NULL UNIQUE,           -- random 12-char base62, rotatable
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX groups_owner ON groups(owner_id, updated_at);

CREATE TABLE members (
  id               TEXT PRIMARY KEY,         -- random 10-char base62
  group_id         TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  position         INTEGER NOT NULL,
  name             TEXT NOT NULL,
  label            TEXT NOT NULL,
  lat              REAL NOT NULL,
  lon              REAL NOT NULL,
  user_id          TEXT REFERENCES users(id) ON DELETE SET NULL,
  source           TEXT NOT NULL CHECK (source IN ('owner', 'friend', 'guest')),
  guest_token_hash TEXT,                     -- SHA-256 (hex) of the guest's member token
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX members_group ON members(group_id, position);
CREATE INDEX members_user ON members(user_id);

CREATE TABLE friendships (                   -- stored both ways: (a,b) and (b,a)
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);
CREATE INDEX friendships_friend ON friendships(friend_id);
