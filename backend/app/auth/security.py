from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError

from app.config import get_settings

_ph = PasswordHasher()
_INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def hash_password(password: str) -> str:
    return _ph.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return _ph.verify(password_hash, password)
    except (VerifyMismatchError, InvalidHashError):
        return False


def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def generate_pat_token() -> tuple[str, str, str]:
    raw = f"ah_{secrets.token_urlsafe(24)}"
    prefix = raw[:11]
    return raw, prefix, sha256_hex(raw)


def normalize_invite_code(code: str) -> str:
    return code.strip().upper()


def generate_invite_code() -> tuple[str, str, str]:
    p1 = "".join(secrets.choice(_INVITE_ALPHABET) for _ in range(4))
    p2 = "".join(secrets.choice(_INVITE_ALPHABET) for _ in range(4))
    raw = f"AH-{p1}-{p2}"
    prefix = raw[:7]
    return raw, prefix, sha256_hex(raw)


def create_jwt_token(user_id: uuid.UUID, username: str) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "username": username,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=settings.jwt_expire_minutes)).timestamp()),
    }
    return jwt.encode(payload, settings.resolved_jwt_secret(), algorithm=settings.jwt_algorithm)


def decode_jwt_token(token: str) -> dict | None:
    settings = get_settings()
    try:
        return jwt.decode(
            token,
            settings.resolved_jwt_secret(),
            algorithms=[settings.jwt_algorithm],
        )
    except jwt.PyJWTError:
        return None
