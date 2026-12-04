const { getDb } = require('./database');

const fail = (error) => ({ ok: false, error });

function isMember(db, userId, groupId) {
    return db
        .prepare('SELECT 1 FROM group_members WHERE user_id = ? AND group_id = ?')
        .get(userId, groupId) !== undefined;
}

function createGroup(creatorId, name) {
    if (typeof name !== 'string' || name.trim() === '') return fail('group name is required');
    name = name.trim();

    const db = getDb();
    const creator = db.prepare('SELECT 1 FROM users WHERE user_id = ?').get(creatorId);
    if (creator === undefined) return fail('creator does not exist');

    const write = db.transaction(() => {
        const result = db
            .prepare('INSERT INTO chat_groups (name, created_by) VALUES (?, ?)')
            .run(name, creatorId);
        const groupId = Number(result.lastInsertRowid);
        db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)')
            .run(groupId, creatorId);
        return { ok: true, groupId };
    });

    try {
        return write();
    } catch (err) {
        if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') return fail('group name already taken');
        throw err;
    }
}

function addMember(groupId, userId, addedBy) {
    const db = getDb();

    const group = db.prepare('SELECT 1 FROM chat_groups WHERE group_id = ?').get(groupId);
    if (group === undefined) return fail('group does not exist');

    if (!isMember(db, addedBy, groupId)) return fail('only members can add people');

    const user = db.prepare('SELECT 1 FROM users WHERE user_id = ?').get(userId);
    if (user === undefined) return fail('user does not exist');

    if (isMember(db, userId, groupId)) return fail('user is already a member');

    db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)')
        .run(groupId, userId);
    return { ok: true };
}

function getMembers(groupId) {
    return getDb()
        .prepare(
            `SELECT u.user_id AS userId, u.username
       FROM group_members gm JOIN users u ON u.user_id = gm.user_id
       WHERE gm.group_id = ? ORDER BY u.user_id`
        )
        .all(groupId);
}

function getUserGroups(userId) {
    return getDb()
        .prepare(
            `SELECT g.group_id AS groupId, g.name
       FROM group_members gm JOIN chat_groups g ON g.group_id = gm.group_id
       WHERE gm.user_id = ? ORDER BY g.group_id`
        )
        .all(userId);
}

module.exports = { createGroup, addMember, getMembers, getUserGroups };

if (require.main === module) {
    const { register } = require('./accounts');
    const { saveMessage, getHistory } = require('./storage');

    const ali = register('ali', 'secret123').userId;
    const bob = register('bob', 'secret123').userId;
    const sara = register('sara', 'secret123').userId;

    const g = createGroup(ali, 'team');
    console.log(g);
    console.log(addMember(g.groupId, bob, ali));
    console.log(addMember(g.groupId, bob, ali));
    console.log(addMember(g.groupId, sara, sara));
    console.log(getMembers(g.groupId));
    console.log(saveMessage({ msgId: 'g1', senderId: ali, text: 'hello team', groupId: g.groupId }));
    console.log(saveMessage({ msgId: 'g2', senderId: sara, text: 'let me in', groupId: g.groupId }));
    console.log(getHistory({ userId: bob, groupId: g.groupId }).map((m) => m.text));
    console.log(getHistory({ userId: sara, groupId: g.groupId }));
    console.log(getUserGroups(bob));
}