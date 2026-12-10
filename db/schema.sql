PRAGMA foreign_keys = ON;
CREATE  TABLE IF NOT EXISTS users
(
    user_id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);
CREATE TABLE IF NOT EXISTS chat_groups (
    group_id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_by INTEGER NOT NULL REFERENCES users(user_id)
    );

CREATE TABLE IF NOT EXISTS group_members (
    group_id INTEGER NOT NULL REFERENCES chat_groups(group_id),
    user_id INTEGER NOT NULL REFERENCES users(user_id),
    PRIMARY KEY (group_id, user_id)
    );

CREATE TABLE IF NOT EXISTS messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    msg_id TEXT NOT NULL UNIQUE,
    sender_id INTEGER NOT NULL REFERENCES users(user_id),
    recipient_id INTEGER REFERENCES users(user_id),
    group_id INTEGER REFERENCES chat_groups(group_id),
    text TEXT NOT NULL,
    timestamp INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((recipient_id IS NULL) <> (group_id IS NULL))
    );

CREATE TABLE IF NOT EXISTS deliveries (
    seq INTEGER NOT NULL REFERENCES messages(seq),
    recipient_id INTEGER NOT NULL REFERENCES users(user_id),
    status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','delivered','acked')),
    PRIMARY KEY (seq, recipient_id)
    );

CREATE INDEX IF NOT EXISTS idx_deliveries_pending
    ON deliveries(recipient_id, status);