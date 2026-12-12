// storage.js - message storage, offline replay, ACKs and history
const { getDb } = require('./database');

const fail = (error) => ({ ok: false, error });

function userExists(db, userId) {
    return db.prepare('SELECT 1 FROM users WHERE user_id = ?').get(userId) !== undefined;
}

function groupExists(db, groupId) {
    return db.prepare('SELECT 1 FROM chat_groups WHERE group_id = ?').get(groupId) !== undefined;
}

function memberExists(db, userId, groupId) {
    return db
        .prepare('SELECT 1 FROM group_members WHERE user_id = ? AND group_id = ?')
        .get(userId, groupId) !== undefined;
}

// one 'pending' delivery row per recipient (group: every member except the sender)
function createDeliveries(db, seq, senderId, recipientId, groupId) {
    let recipients;
    if (groupId === null) {
        recipients = [recipientId];
    } else {
        recipients = db
            .prepare('SELECT user_id FROM group_members WHERE group_id = ? AND user_id != ?')
            .all(groupId, senderId)
            .map((r) => r.user_id);
    }
    const insert = db.prepare('INSERT OR IGNORE INTO deliveries (seq, recipient_id) VALUES (?, ?)');
    for (const userId of recipients) insert.run(seq, userId);
    return recipients;
}

function saveMessage({ msgId, senderId, text, recipientId = null, groupId = null, timestamp = null }) {
    // 1. check the input
    if (typeof msgId !== 'string' || msgId.trim() === '') return fail('msgId is required');
    msgId = msgId.trim();
    if (typeof text !== 'string' || text.trim() === '') return fail('message text is required');
    if ((recipientId === null) === (groupId === null)) {
        return fail('give exactly one of recipientId or groupId');
    }
    timestamp = Number.isFinite(timestamp) ? timestamp : null;

    // 2. check that the people and the group exist
    const db = getDb();
    if (!userExists(db, senderId)) return fail('sender does not exist');
    if (recipientId !== null && !userExists(db, recipientId)) return fail('recipient does not exist');
    if (groupId !== null) {
        if (!groupExists(db, groupId)) return fail('group does not exist');
        if (!memberExists(db, senderId, groupId)) return fail('sender is not a member of this group');
    }

    // 3. insert + deliveries together (all or nothing)
    const write = db.transaction(() => {
        const result = db
            .prepare(
                'INSERT OR IGNORE INTO messages (msg_id, sender_id, recipient_id, group_id, text, timestamp) ' +
                'VALUES (?, ?, ?, ?, ?, ?)'
            )
            .run(msgId, senderId, recipientId, groupId, text, timestamp);

        if (result.changes === 0) {                       // msg_id already exists
            const old = db
                .prepare('SELECT seq, sender_id FROM messages WHERE msg_id = ?')
                .get(msgId);
            if (!old) return fail('message could not be saved');
            if (old.sender_id !== senderId) return fail('msgId already used by another sender');
            return { ok: true, seq: old.seq, isNew: false, recipients: [] };
        }

        const seq = Number(result.lastInsertRowid);
        const recipients = createDeliveries(db, seq, senderId, recipientId, groupId);
        return { ok: true, seq, isNew: true, recipients };
    });

    return write();
}

// everything this user has not acknowledged yet, oldest first
function getPending(userId) {
    return getDb()
        .prepare(
            `SELECT m.seq, m.msg_id AS msgId, m.sender_id AS senderId,
                    u.username AS senderName, m.group_id AS groupId,
                    m.text, m.timestamp, m.created_at AS createdAt
             FROM deliveries d
                      JOIN messages m ON m.seq = d.seq
                      JOIN users u ON u.user_id = m.sender_id
             WHERE d.recipient_id = ? AND d.status != 'acked'
             ORDER BY m.seq ASC`
        )
        .all(userId);
}

// true if a delivery was updated; safe to call twice
function markAcked(seq, userId) {
    const result = getDb()
        .prepare("UPDATE deliveries SET status = 'acked' WHERE seq = ? AND recipient_id = ?")
        .run(seq, userId);
    return result.changes > 0;
}

// one conversation, oldest first (direct: contactId, group: groupId)
function getHistory({ userId, contactId = null, groupId = null, limit = 50, beforeSeq = null }) {
    if ((contactId === null) === (groupId === null)) return [];
    const db = getDb();

    let where;
    const params = [];
    if (groupId !== null) {
        if (!memberExists(db, userId, groupId)) return [];   // non-members see nothing
        where = 'm.group_id = ?';
        params.push(groupId);
    } else {
        where = '((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))';
        params.push(userId, contactId, contactId, userId);
    }
    if (beforeSeq !== null) {
        where += ' AND m.seq < ?';
        params.push(beforeSeq);
    }
    params.push(limit);

    const rows = db
        .prepare(
            `SELECT m.seq, m.msg_id AS msgId, m.sender_id AS senderId,
                    u.username AS senderName, m.group_id AS groupId,
                    m.text, m.timestamp, m.created_at AS createdAt
             FROM messages m JOIN users u ON u.user_id = m.sender_id
             WHERE ${where} ORDER BY m.seq DESC LIMIT ?`
        )
        .all(...params);
    return rows.reverse();                                 // back to oldest-first
}

// every chat of this user at once (one-to-one both ways, and every group they are in):
// the newest `limit` messages, oldest first, with the names needed to file each one
function getAllHistory({ userId, limit = 200 }) {
    const rows = getDb()
        .prepare(
            `SELECT m.seq, m.msg_id AS msgId, m.sender_id AS senderId,
                    su.username AS senderName, ru.username AS recipientName,
                    g.name AS groupName, m.group_id AS groupId,
                    m.text, m.timestamp, m.created_at AS createdAt
             FROM messages m
                      JOIN users su ON su.user_id = m.sender_id
                      LEFT JOIN users ru ON ru.user_id = m.recipient_id
                      LEFT JOIN chat_groups g ON g.group_id = m.group_id
             WHERE (m.group_id IS NULL AND (m.sender_id = ? OR m.recipient_id = ?))
                OR m.group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)
             ORDER BY m.seq DESC LIMIT ?`
        )
        .all(userId, userId, userId, limit);
    return rows.reverse();                                 // back to oldest-first
}

module.exports = { saveMessage, getPending, markAcked, getHistory, getAllHistory };