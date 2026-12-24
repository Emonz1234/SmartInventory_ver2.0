"""Offline credentials and request-bound Server authority; no new persistence."""
import json
from contextlib import contextmanager
from contextvars import ContextVar
from django.contrib.auth import hashers

_operator = ContextVar('verified_operator', default=None)


@contextmanager
def operator_authority(identity):
    token = _operator.set(identity)
    try:
        yield
    finally:
        _operator.reset(token)


class AuthService:
    def __init__(self, store):
        self.store = store
        self.offline_denied = set()

    def block_offline(self, user_id):
        self.offline_denied.add(user_id)

    def allow_offline(self, user_id):
        self.offline_denied.discard(user_id)

    def identity(self, user_id=None, username=None):
        with self.store.transaction(write=False) as db:
            for row in db.execute("SELECT body FROM edge_records WHERE key LIKE 'auth:%'"):
                data = json.loads(row[0])['data']
                if (user_id is not None and data['id'] == user_id) or (username is not None and data['username'] == username):
                    return data
        raise ValueError('User is not authorized in the local snapshot; synchronize this device first')

    @staticmethod
    def public(data):
        return {k: data[k] for k in ('id', 'username', 'permissions', 'roles')} | {'authenticated': True}

    def login(self, username, password):
        if not isinstance(username, str) or not isinstance(password, str):
            raise ValueError('Invalid credentials')
        valid, data = False, None
        try:
            data = self.identity(username=username)
            if data['id'] in self.offline_denied:
                raise ValueError('Account requires Server authentication')
            encoded = data['password_hash']
            available = [hashers.PBKDF2PasswordHasher, hashers.PBKDF2SHA1PasswordHasher,
                         hashers.ScryptPasswordHasher, hashers.Argon2PasswordHasher, hashers.BCryptSHA256PasswordHasher]
            hasher = next((cls() for cls in available if cls.algorithm == encoded.split('$')[0]), None)
            valid = bool(hasher and hasher.verify(password, encoded))
        except (ValueError, TypeError, ImportError):
            pass
        if not valid:
            raise ValueError('Invalid credentials or user not yet synchronized')
        return self.public(data)

    def authorize(self, user_id, permission):
        data = self.identity(user_id=user_id)
        verified = _operator.get()
        if verified is not None:
            if verified['id'] != user_id or permission not in verified['permissions']:
                raise ValueError('Operator permission denied')
            # Journal credentials still come from the original device-scoped
            # snapshot. An online grant cannot invent a signed replay token.
            if permission == 'inventory.move' and ('inventory.move' not in data.get('permissions', []) or not data.get('grant')):
                raise ValueError('Wait for the signed inventory grant to synchronize')
            return {**data, **verified}
        if user_id in self.offline_denied:
            raise ValueError('Account requires Server authentication')
        permissions = data.get('permissions')
        if not isinstance(permissions, list) or not all(isinstance(p, str) for p in permissions) or permission not in permissions:
            raise ValueError('Local permission denied')
        return data
