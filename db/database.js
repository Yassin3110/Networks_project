// database.js - opens the SQLite file once and makes sure the tables exist
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.CHAT_DB_PATH ||
    path.join(__dirname, '..', 'identifier.sqlite');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let db = null;

// databases created before the timestamp column existed get it added here
function migrate(database) {
    const cols = database.prepare('PRAGMA table_info(messages)').all();
    if (!cols.some((c) => c.name === 'timestamp')) {
        database.exec('ALTER TABLE messages ADD COLUMN timestamp INTEGER');
    }
}

function getDb() {
    if (db === null) {
        db = new Database(DB_PATH);
        db.pragma('foreign_keys = ON');
        // WAL = new writes are appended to a log file instead of rewriting the database,
        // so a save takes ~0.3 ms instead of ~15 ms. Data still survives a server restart.
        db.pragma('journal_mode = WAL');
        db.pragma('synchronous = NORMAL');
        db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));   // safe: IF NOT EXISTS
        migrate(db);
    }
    return db;
}

function closeDb() {
    if (db !== null) {
        db.close();
        db = null;
    }
}

module.exports = { getDb, closeDb, DB_PATH };