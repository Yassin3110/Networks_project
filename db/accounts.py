import hashlib
import hmac
import os
import sqlite3
from db.init_db import get_connection
SALT_BYTES = 16
MIN_PASSWORD_LENGTH = 8
SCRYPT_N = 2 ** 14
SCRYPT_R = 8
SCRYPT_P = 1
def validate(username: str, password: str):
    if username.strip() == "" or password.strip() == "":
        return "username and password are required"
    if len(password) < MIN_PASSWORD_LENGTH:
        return f"password must be at least {MIN_PASSWORD_LENGTH} characters"
    return None
def get_user_id(username: str):
    conn = get_connection()
    row = conn.execute(
        "SELECT user_id FROM users WHERE username = ?", (username,)
    ).fetchone()
    conn.close()
    return row["user_id"] if row else None
def hash_password(password: str, salt: bytes) -> str:
    return hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P,
    ).hex()



def register(username: str, password: str):
    error = validate(username, password)
    if error:
        return False,error
    username = username.strip()
    salt = os.urandom(SALT_BYTES)
    password_hash = hash_password(password, salt)
    conn = get_connection()
    try:
        cur = conn.execute(
            "INSERT INTO users (username, salt, password_hash) VALUES (?, ?, ?)",
            (username, salt.hex(), password_hash),
    )
        conn.commit()
        return True, cur.lastrowid
    except sqlite3.IntegrityError:
        return False, "username already taken"
    finally:
        conn.close()


def login(username: str, password: str):
    if not isinstance(username, str) or not isinstance(password, str):
        return False, "invalid username or password"
    username = username.strip()
    if username == "" or password == "":
        return False, "invalid username or password"

    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT user_id, salt, password_hash FROM users WHERE username = ?",
            (username,),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return False, "invalid username or password"
    salt = bytes.fromhex(row["salt"])
    typed_hash = hash_password(password, salt)

    if hmac.compare_digest(typed_hash, row["password_hash"]):
        return True, row["user_id"]
    return False, "invalid username or password"
