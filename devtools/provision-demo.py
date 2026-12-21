"""Provision the dedicated demo user through the public API before enabling login."""
import json
import os
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def provision(base, password):
    url = urlsplit(base)
    if url.scheme != 'https' and not (url.scheme == 'http' and url.hostname in ('localhost', '127.0.0.1', '::1')):
        raise ValueError('Use HTTPS or a loopback API address')
    if not 16 <= len(password.encode()) <= 72:
        raise ValueError('Set a dedicated random APP_DEMO_PASSWORD (16–72 bytes)')
    identity = dict(email='yanshi@example.invalid', password=password, accountType='PERSONAL')
    def post(path, body):
        req = Request(base.rstrip('/') + '/api/v1/auth/' + path, data=json.dumps(body).encode(),
                      headers={'Content-Type': 'application/json'})
        with build_opener(NoRedirect()).open(req, timeout=20) as res:
            return json.load(res)['data']['user']
    try:
        user = post('register', dict(identity, displayName='共享演示账号'))
    except HTTPError as exc:
        if exc.code != 409:
            raise
        user = post('login', identity)  # Never take over or reset an existing account.
    if user['email'] != identity['email'] or user['role'] != 'PERSONAL_USER':
        raise RuntimeError('Unexpected account identity')
    print('Demo personal account verified:', user['id'])


if __name__ == '__main__':
    provision(os.environ['DEMO_API_BASE'], os.environ['APP_DEMO_PASSWORD'])
