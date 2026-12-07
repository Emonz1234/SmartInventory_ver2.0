"""Operator UI is an authenticated Server API client, never a bypass to Serial."""
import json
import http.cookiejar
import urllib.request
import urllib.error
import ssl
from urllib.parse import urlsplit


class ServerRejected(ValueError):
    """The Server answered. Never reinterpret this as an offline login."""
    def __init__(self, message, status_code=503):
        super().__init__(message)
        self.status_code = status_code


class ServerUnreachable(ConnectionError):
    """No HTTP response; the existing offline policy may apply."""


class OperatorClient:
    def __init__(self, server_url):
        self.url = server_url.rstrip('/')
        parsed = urlsplit(self.url)
        if parsed.scheme not in ('http', 'https') or not parsed.netloc or parsed.username or parsed.password:
            raise ValueError('SERVER_URL must be an http(s) origin without credentials')
        self.cookies = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookies))

    def request(self, path, method='GET', body=None):
        csrf = next((c.value for c in self.cookies if c.name == 'csrftoken'), '')
        request = urllib.request.Request(self.url + '/api/' + path, method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={'Content-Type': 'application/json', 'X-CSRFToken': csrf,
                     'Referer': self.url + '/', 'Origin': self.url})
        try:
            with self.opener.open(request, timeout=5) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            try:
                detail = json.load(exc).get('error', f'HTTP {exc.code}')
            except (ValueError, AttributeError):
                detail = f'HTTP {exc.code}'
            raise ServerRejected(f'Server authentication request rejected (HTTP {exc.code})', exc.code) from None
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, ssl.SSLError):
                raise ServerRejected('Server TLS verification failed') from None
            raise ServerUnreachable('Server connection unavailable') from None
        except (TimeoutError, ConnectionError, OSError):
            raise ServerUnreachable('Server connection unavailable') from None
        except (ValueError, TypeError):
            raise ServerRejected('Invalid Server session response') from None

    def login(self, username, password):
        self.request('session')
        return self.request('session', 'POST', {'username': username, 'password': password})


def read_edge(url, token, operator_session=''):
    """Read the HTTP operator projection, never an internal MQTT snapshot."""
    request = urllib.request.Request(url + '/api/device/snapshot', headers={
        'Authorization': 'Bearer ' + token, 'X-Operator-Session': operator_session})
    with urllib.request.urlopen(request, timeout=3) as response:
        return json.load(response)
