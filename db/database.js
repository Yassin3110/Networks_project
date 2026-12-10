const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.CHAT_DB_PATH ||
    path.join(__dirname, '..', 'identifier.sqlite');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let db = null;

function getDb() {
    if (db === null) {
        db = new Database(DB_PATH);
        db.pragma('foreign_keys = ON');
        db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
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