const crypto = require('crypto');
const { getDb } = require('./database');

const SALT_BYTES = 16;
const MIN_PASSWORD_LENGTH = 6;

function hashPassword(password, salt) {
    return crypto
        .scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 })
        .toString('hex');
}

function validateInput(username, password) {
    if (typeof username !== 'string' || typeof password !== 'string') {
        return 'username and password must be text';
    }
    if (username.trim() === '' || password.trim() === '') {
        return 'username and password are required';
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
        return `password must be at least ${MIN_PASSWORD_LENGTH} characters`;
    }
    return null;
}

function register(username, password) {
    const error = validateInput(username, password);
    if (error) return { ok: false, error };

    username = username.trim();
    const salt = crypto.randomBytes(SALT_BYTES);
    const passwordHash = hashPassword(password, salt);

    try {
        const result = getDb()
            .prepare('INSERT INTO users (username, salt, password_hash) VALUES (?, ?, ?)')
            .run(username, salt.toString('hex'), passwordHash);
        return { ok: true, userId: Number(result.lastInsertRowid) };
    } catch (err) {
        if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
            return { ok: false, error: 'username already taken' };
        }
        throw err;
    }
}

function login(username, password) {
    const fail = () => ({ ok: false, error: 'invalid username or password' });

    if (typeof username !== 'string' || typeof password !== 'string') return fail();
    username = username.trim();
    if (username === '' || password === '') return fail();

    const row = getDb()
        .prepare('SELECT user_id, salt, password_hash FROM users WHERE username = ?')
        .get(username);
    if (!row) return fail();

    const typed = Buffer.from(hashPassword(password, Buffer.from(row.salt, 'hex')), 'hex');
    const stored = Buffer.from(row.password_hash, 'hex');

    if (typed.length === stored.length && crypto.timingSafeEqual(typed, stored)) {
        return { ok: true, userId: row.user_id };
    }
    return fail();
}

module.exports = { register, login };

if (require.main === module) {
    console.log(register('ali', 'secret123'));
    console.log(register('ali', 'secret123'));
    console.log(register('bob', '123'));
    console.log(login('ali', 'secret123'));
    console.log(login('ali', 'wrongpass'));
}

