import sqlite3

from db.init_db import get_connection
def is_member(conn, user_id, group_id):
    row = conn.execute(
        "SELECT 1 FROM group_members WHERE user_id = ? AND group_id = ?",
        (user_id, group_id),
    ).fetchone()
    return row is not None


def create_group(creator_id, name):
    if not isinstance(name, str) or name.strip() == "":
        return False, "group name is required"
    name = name.strip()
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT 1 FROM users WHERE user_id = ?", (creator_id,)
        ).fetchone()
        if row is None:
            return False, "creator does not exist"

        cur = conn.execute(
            "INSERT INTO chat_groups (name, created_by) VALUES (?, ?)",
            (name, creator_id),
        )
        group_id = cur.lastrowid
        conn.execute(
            "INSERT INTO group_members (group_id, user_id) VALUES (?, ?)",
            (group_id, creator_id),
        )
        conn.commit()
        return True, group_id
    except sqlite3.IntegrityError:
        return False, "group name already taken"
    finally:
        conn.close()

def add_member(group_id, user_id, added_by):
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT 1 FROM chat_groups WHERE group_id = ?", (group_id,)
        ).fetchone()
        if row is None:
            return False, "group does not exist"

        if not is_member(conn, added_by, group_id):
            return False, "only members can add people"

        row = conn.execute(
            "SELECT 1 FROM users WHERE user_id = ?", (user_id,)
        ).fetchone()
        if row is None:
            return False, "user does not exist"

        conn.execute(
            "INSERT INTO group_members (group_id, user_id) VALUES (?, ?)",
            (group_id, user_id),
        )
        conn.commit()
        return True, "added"
    except sqlite3.IntegrityError:
        return False, "user is already a member"
    finally:
        conn.close()

def get_members(group_id):
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT u.user_id, u.username FROM group_members gm "
            "JOIN users u ON u.user_id = gm.user_id "
            "WHERE gm.group_id = ? ORDER BY u.user_id",
            (group_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()

def get_user_groups(user_id):
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT g.group_id, g.name FROM group_members gm "
            "JOIN chat_groups g ON g.group_id = gm.group_id "
            "WHERE gm.user_id = ? ORDER BY g.group_id",
            (user_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()



