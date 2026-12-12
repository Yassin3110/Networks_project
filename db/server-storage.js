// server-storage.js - adapter between the server (usernames, string ids)
// and the database layer (integer ids, seq). The server only imports this file.
const { getDb } = require('./database');
const storage = require('./storage');
const groups = require('./groups');
const accounts = require('./accounts');

// ---- name <-> id helpers ----
function userIdOf(db, username) {
    if (typeof username !== 'string') return null;
    const row = db.prepare('SELECT user_id FROM users WHERE username = ?').get(username.trim());
    return row ? row.user_id : null;
}

function usernameOf(db, userId) {
    const row = db.prepare('SELECT username FROM users WHERE user_id = ?').get(userId);
    return row ? row.username : null;
}

function groupIdOf(db, name) {
    if (typeof name !== 'string') return null;
    const row = db.prepare('SELECT group_id FROM chat_groups WHERE name = ?').get(name.trim());
    return row ? row.group_id : null;
}

// rows without a stored timestamp fall back to created_at (UTC) in ms
function fallbackTimestamp(createdAt) {
    return Date.parse(String(createdAt).replace(' ', 'T') + 'Z');
}

function toServerMessage(row) {
    const msg = {
        id: row.id,
        type: 'deliver',
        from: row.fromName,
        text: row.text,
        timestamp: row.timestamp,
    };
    if (row.groupName !== null) msg.group = row.groupName;
    else msg.to = row.toName;
    return msg;
}

// ---- the 6 functions the server expects ----

// msg = { id, type, from, to OR group, text, timestamp }
function saveMessage(msg) {
    const db = getDb();
    const hasTo = msg.to !== undefined && msg.to !== null;
    const hasGroup = msg.group !== undefined && msg.group !== null;
    if (hasTo === hasGroup) return { ok: false, error: 'give exactly one of to or group' };

    const senderId = userIdOf(db, msg.from);
    if (senderId === null) return { ok: false, error: 'sender does not exist' };

    let recipientId = null;
    let groupId = null;
    if (hasTo) {
        recipientId = userIdOf(db, msg.to);
        if (recipientId === null) return { ok: false, error: 'recipient does not exist' };
    } else {
        groupId = groupIdOf(db, msg.group);
        if (groupId === null) return { ok: false, error: 'group does not exist' };
    }

    const result = storage.saveMessage({
        msgId: msg.id,
        senderId,
        text: msg.text,
        recipientId,
        groupId,
        timestamp: msg.timestamp,
    });
    if (!result.ok) return { ok: false, error: result.error };

    return {
        ok: true,
        isNew: result.isNew,
        recipients: result.recipients.map((id) => usernameOf(db, id)),
    };
}

// undelivered messages for this user that come after message lastId, oldest first
function fetchAfter(username, lastId = null) {
    const db = getDb();
    const userId = userIdOf(db, username);
    if (userId === null) return [];

    let afterSeq = 0;
    if (lastId !== null && lastId !== undefined) {
        const row = db.prepare('SELECT seq FROM messages WHERE msg_id = ?').get(lastId);
        if (row) afterSeq = row.seq;                  // unknown id: return everything
    }

    const rows = db
        .prepare(
            `SELECT m.msg_id AS id, su.username AS fromName, ru.username AS toName,
              g.name AS groupName, m.text, m.timestamp, m.created_at AS createdAt
       FROM deliveries d
       JOIN messages m ON m.seq = d.seq
       JOIN users su ON su.user_id = m.sender_id
       LEFT JOIN users ru ON ru.user_id = m.recipient_id
       LEFT JOIN chat_groups g ON g.group_id = m.group_id
       WHERE d.recipient_id = ? AND d.status != 'acked' AND m.seq > ?
       ORDER BY m.seq ASC`
        )
        .all(userId, afterSeq);

    return rows.map((r) => {
        if (r.timestamp === null) r.timestamp = fallbackTimestamp(r.createdAt);
        return toServerMessage(r);
    });
}

// messageId is the string id (msg_id), not seq
function markDelivered(username, messageId) {
    const db = getDb();
    const userId = userIdOf(db, username);
    if (userId === null) return false;
    const row = db.prepare('SELECT seq FROM messages WHERE msg_id = ?').get(messageId);
    if (!row) return false;
    return storage.markAcked(row.seq, userId);
}

// The recipient's phone confirmed a message: marks that delivery acked and says
// who should hear about it. Returns null if the message is unknown, is not addressed
// to this user, or was ALREADY acked (a repeated ack must not send a second receipt).
// Otherwise { sender, to } for a one-to-one message, or { sender, group, acked, total }
// for a group: acked = members whose copy is acked, total = members except the sender.
function acknowledge(username, messageId) {
    const db = getDb();
    const userId = userIdOf(db, username);
    if (userId === null || typeof messageId !== 'string') return null;
    const row = db
        .prepare(
            `SELECT m.seq, su.username AS sender, g.name AS groupName, d.status
             FROM messages m
                      JOIN deliveries d ON d.seq = m.seq AND d.recipient_id = ?
                      JOIN users su ON su.user_id = m.sender_id
                      LEFT JOIN chat_groups g ON g.group_id = m.group_id
             WHERE m.msg_id = ?`
        )
        .get(userId, messageId);
    if (!row || row.status === 'acked') return null;   // read BEFORE marking: markAcked is true twice
    storage.markAcked(row.seq, userId);
    if (row.groupName === null) return { sender: row.sender, to: username };
    const counts = db
        .prepare("SELECT COUNT(*) AS total, SUM(status = 'acked') AS acked FROM deliveries WHERE seq = ?")
        .get(row.seq);
    return { sender: row.sender, group: row.groupName, acked: counts.acked, total: counts.total };
}

// username of whoever sent the message with this id, or null if there is none
function messageSender(messageId) {
    if (typeof messageId !== 'string') return null;
    const row = getDb()
        .prepare('SELECT u.username FROM messages m JOIN users u ON u.user_id = m.sender_id WHERE m.msg_id = ?')
        .get(messageId);
    return row ? row.username : null;
}

function userExists(username) {
    return userIdOf(getDb(), username) !== null;
}

// array of usernames, or null if the group does not exist
function getGroupMembers(groupName) {
    const db = getDb();
    const groupId = groupIdOf(db, groupName);
    if (groupId === null) return null;
    return groups.getMembers(groupId).map((m) => m.username);
}

// members = usernames, the first one is the creator
function createGroup(groupName, members) {
    const db = getDb();
    if (!Array.isArray(members) || members.length === 0) {
        return { ok: false, error: 'a group needs at least one member' };
    }
    const unique = [...new Set(members.map((m) => String(m).trim()))];
    const ids = unique.map((name) => userIdOf(db, name));
    const missing = unique.filter((_, i) => ids[i] === null);
    if (missing.length > 0) return { ok: false, error: `unknown user: ${missing.join(', ')}` };

    const created = groups.createGroup(ids[0], groupName);
    if (!created.ok) return { ok: false, error: created.error };

    for (let i = 1; i < ids.length; i++) {
        const added = groups.addMember(created.groupId, ids[i], ids[0]);
        if (!added.ok) return { ok: false, error: added.error };
    }
    return { ok: true };
}

// ---- extras for the registration and history features ----

// full chat log for a second device. options: { contact } or { group }, plus limit, beforeSeq.
// With neither contact nor group: the newest `limit` messages of ALL this user's chats,
// oldest first, each with "to" (one-to-one) or "group" set.
function getHistory(username, { contact = null, group = null, limit = 50, beforeSeq = null } = {}) {
    const db = getDb();
    const userId = userIdOf(db, username);
    if (userId === null) return [];

    if (contact === null && group === null) {
        return storage.getAllHistory({ userId, limit }).map((r) => {
            const msg = {
                seq: r.seq,
                id: r.msgId,
                type: 'deliver',
                from: r.senderName,
                text: r.text,
                timestamp: r.timestamp !== null ? r.timestamp : fallbackTimestamp(r.createdAt),
            };
            if (r.groupName !== null) msg.group = r.groupName;
            else msg.to = r.recipientName;
            return msg;
        });
    }

    const contactId = contact === null ? null : userIdOf(db, contact);
    const groupId = group === null ? null : groupIdOf(db, group);
    if ((contact !== null && contactId === null) || (group !== null && groupId === null)) return [];

    const rows = storage.getHistory({ userId, contactId, groupId, limit, beforeSeq });
    return rows.map((r) => {
        const msg = {
            seq: r.seq,
            id: r.msgId,
            type: 'deliver',
            from: r.senderName,
            text: r.text,
            timestamp: r.timestamp !== null ? r.timestamp : fallbackTimestamp(r.createdAt),
        };
        if (group !== null) msg.group = group;
        else msg.to = r.senderId === userId ? contact : username;
        return msg;
    });
}

// thin wrappers so the server only imports this file
const register = (username, password) => accounts.register(username, password);
const login = (username, password) => accounts.login(username, password);

module.exports = {
    saveMessage, fetchAfter, markDelivered, acknowledge, messageSender, userExists, getGroupMembers, createGroup,
    getHistory, register, login,
};