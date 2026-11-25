import sqlite3

from db.init_db import get_connection
def user_exists(conn , user_id):
    row = conn.execute(
        "SELECT user_id FROM users WHERE user_id = ?",(user_id,)
    ).fetchone()
    return row is not None
def member_exists(conn , user_id , group_id):
    row = conn.execute(
        "SELECT group_id FROM group_members WHERE user_id = ? AND group_id = ?",(user_id,group_id)
    ).fetchone()
    return row is not None

def group_exists(conn, group_id):
    row = conn.execute(
        "SELECT 1 FROM chat_groups WHERE group_id = ?", (group_id,)
    ).fetchone()
    return row is not None

def create_deliveries(conn, seq, sender_id, recipient_id, group_id):
    if group_id is None:
        recipients = [recipient_id]
    else:
        rows = conn.execute(
            "SELECT user_id FROM group_members "
            "WHERE group_id = ? AND user_id != ?",
            (group_id, sender_id),
        ).fetchall()
        recipients = [r["user_id"] for r in rows]

    for uid in recipients:
        conn.execute(
            "INSERT OR IGNORE INTO deliveries (seq, recipient_id) VALUES (?, ?)",
            (seq, uid),
        )
    return recipients

def save_message(msg_id, sender_id, text, recipient_id=None, group_id=None):
    if not isinstance(msg_id, str) or msg_id.strip() == "":
        return False, "msg_id is required"
    if not isinstance(text, str) or text.strip() == "":
        return False, "message text is required"
    if (recipient_id is None) == (group_id is None):
        return False, "give exactly one of recipient_id or group_id"
    conn = get_connection()
    try:
        if not user_exists(conn, sender_id):
            return False, "sender does not exist"

        if recipient_id is not None and not user_exists(conn, recipient_id):
            return False, "recipient does not exist"
        if group_id is not None:
            if not group_exists(conn, group_id):
                return False, "group does not exist"
            if not member_exists(conn, sender_id, group_id):
                return False, "sender is not a member of this group"
        cur = conn.execute(
            "INSERT OR IGNORE INTO messages "
            "(msg_id, sender_id, recipient_id, group_id, text) "
            "VALUES (?, ?, ?, ?, ?)",
            (msg_id, sender_id, recipient_id, group_id, text),
        )

        if cur.rowcount == 0:
            old = conn.execute(
            "SELECT seq, sender_id FROM messages WHERE msg_id = ?", (msg_id,)
            ).fetchone()
            if old is None:
                return False, "message could not be saved"
            if old["sender_id"] != sender_id:
                return False, "msg_id already used by another sender"

            return True, {"seq": old["seq"], "new": False, "recipients": []}
        seq = cur.lastrowid
        recipients = create_deliveries(conn, seq, sender_id, recipient_id, group_id)
        conn.commit()
        return True, {"seq": seq, "new": True, "recipients": recipients}
    finally:
        conn.close()
def get_pending(user_id):
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT m.seq, m.msg_id, m.sender_id, u.username AS sender_name, "
            "       m.group_id, m.text, m.created_at "
            "FROM deliveries d "
            "JOIN messages m ON m.seq = d.seq "
            "JOIN users u ON u.user_id = m.sender_id "
            "WHERE d.recipient_id = ? AND d.status != 'acked' "
            "ORDER BY m.seq ASC", (user_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()
def mark_acked(seq, user_id):
    conn = get_connection()
    try:
        cur = conn.execute(
            "UPDATE deliveries SET status = 'acked' "
            "WHERE seq = ? AND recipient_id = ?",
            (seq, user_id),
        )
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def get_history(user_id, contact_id=None, group_id=None, limit=50, before_seq=None):
    if (contact_id is None) == (group_id is None):
        return []
    conn = get_connection()
    try:
        if group_id is not None:
            if not member_exists(conn, user_id, group_id):
                return []
            where = "m.group_id = ?"
            params = [group_id]
        else:
            where = ("((m.sender_id = ? AND m.recipient_id = ?) "
                 "OR (m.sender_id = ? AND m.recipient_id = ?))")
            params = [user_id, contact_id, contact_id, user_id]

        if before_seq is not None:
            where += " AND m.seq < ?"
            params.append(before_seq)
        params.append(limit)

        rows = conn.execute(
            "SELECT m.seq, m.msg_id, m.sender_id, u.username AS sender_name, "
            "       m.group_id, m.text, m.created_at "
            "FROM messages m JOIN users u ON u.user_id = m.sender_id "
            "WHERE " + where + " ORDER BY m.seq DESC LIMIT ?",
            params,
        ).fetchall()
        return [dict(r) for r in reversed(rows)]
    finally:
        conn.close()