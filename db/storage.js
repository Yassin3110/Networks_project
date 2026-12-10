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

function saveMessage({ msgId, senderId, text, recipientId = null, groupId = null }) {
    if (typeof msgId !== 'string' || msgId.trim() === '') return fail('msgId is required');
    msgId = msgId.trim();
    if (typeof text !== 'string' || text.trim() === '') return fail('message text is required');
    if ((recipientId === null) === (groupId === null)) {
        return fail('give exactly one of recipientId or groupId');
    }

    const db = getDb();
    if (!userExists(db, senderId)) return fail('sender does not exist');
    if (recipientId !== null && !userExists(db, recipientId)) return fail('recipient does not exist');
    if (groupId !== null) {
        if (!groupExists(db, groupId)) return fail('group does not exist');
        if (!memberExists(db, senderId, groupId)) return fail('sender is not a member of this group');
    }

    const write = db.transaction(() => {
        const result = db
            .prepare(
                'INSERT OR IGNORE INTO messages (msg_id, sender_id, recipient_id, group_id, text) ' +
                'VALUES (?, ?, ?, ?, ?)'
            )
            .run(msgId, senderId, recipientId, groupId, text);

        if (result.changes === 0) {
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

function getPending(userId) {
    return getDb()
        .prepare(
            `SELECT m.seq, m.msg_id AS msgId, m.sender_id AS senderId,
              u.username AS senderName, m.group_id AS groupId,
              m.text, m.created_at AS createdAt
       FROM deliveries d
       JOIN messages m ON m.seq = d.seq
       JOIN users u ON u.user_id = m.sender_id
       WHERE d.recipient_id = ? AND d.status != 'acked'
       ORDER BY m.seq ASC`
        )
        .all(userId);
}

function markAcked(seq, userId) {
    const result = getDb()
        .prepare("UPDATE deliveries SET status = 'acked' WHERE seq = ? AND recipient_id = ?")
        .run(seq, userId);
    return result.changes > 0;
}

function getHistory({ userId, contactId = null, groupId = null, limit = 50, beforeSeq = null }) {
    if ((contactId === null) === (groupId === null)) return [];
    const db = getDb();

    let where;
    const params = [];
    if (groupId !== null) {
        if (!memberExists(db, userId, groupId)) return [];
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
            `SELECT m.seq,
                    m.msg_id     AS msgId,
                    m.sender_id  AS senderId,
                    u.username   AS senderName,
                    m.group_id   AS groupId,
                    m.text,
                    m.created_at AS createdAt
             FROM messages m
                      JOIN users u ON u.user_id = m.sender_id
             WHERE ${where}
             ORDER BY m.seq DESC LIMIT ?`
        )
        .all(...params);
    return rows.reverse();

}


module.exports = { saveMessage, getPending, markAcked, getHistory };

if (require.main === module) {
    const { register } = require('./accounts');
    const ali = register('ali', 'secret123').userId;
    const bob = register('bob', 'secret123').userId;

    console.log(saveMessage({ msgId: 'm1', senderId: ali, text: 'hi bob', recipientId: bob }));
    console.log(saveMessage({ msgId: 'm1', senderId: ali, text: 'hi bob', recipientId: bob }));
    console.log(saveMessage({ msgId: 'm1', senderId: bob, text: 'hijack', recipientId: ali }));
    console.log(saveMessage({ msgId: 'm2', senderId: ali, text: 'x', recipientId: 999 }));
    console.log(saveMessage({ msgId: 'm3', senderId: ali, text: 'x' }));
    console.log(saveMessage({ msgId: 'm4', senderId: ali, text: '   ', recipientId: bob }));
    console.log(getPending(bob));
    console.log(getPending(ali));
    console.log(markAcked(1, bob));
    console.log(getPending(bob));
    console.log(markAcked(99, bob));
    console.log(markAcked(1, ali));
    saveMessage({ msgId: 'm5', senderId: bob, text: 'hi ali', recipientId: ali });
    console.log(getHistory({ userId: ali, contactId: bob }).map((m) => m.text));
    console.log(getHistory({ userId: bob, contactId: ali }).map((m) => m.text));
    console.log(getHistory({ userId: ali, contactId: bob, limit: 1 }).map((m) => m.text));
}