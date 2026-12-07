"""Create a local CA and broker certificate. Keep ca.key on the Server machine."""
import argparse
import ipaddress
import os
from pathlib import Path
import re
import shutil
import subprocess


def find_openssl(executable=None):
    if executable:
        resolved = shutil.which(executable)
        if resolved:
            return resolved
        raise ValueError(f'OpenSSL executable not found: {executable}')
    resolved = shutil.which('openssl')
    if resolved:
        return resolved
    if os.name == 'nt':
        candidates = []
        git = shutil.which('git')
        if git:
            candidates.append(Path(git).resolve().parent.parent / 'usr/bin/openssl.exe')
        for variable in ('ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'):
            root = os.environ.get(variable)
            if root:
                folder = Path(root) / ('Programs/Git' if variable == 'LOCALAPPDATA' else 'Git')
                candidates.append(folder / 'usr/bin/openssl.exe')
        for candidate in candidates:
            if candidate.is_file():
                return str(candidate)
    raise ValueError('OpenSSL was not found. Add it to PATH or pass --openssl "C:/path/to/openssl.exe".')


def create(host, directory, openssl=None):
    if not re.fullmatch(r'[a-zA-Z0-9.-]+', host):
        raise ValueError('Expected a DNS hostname or IPv4 address')
    executable = find_openssl(openssl)
    directory = Path(directory).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    if any((directory / name).exists() for name in ('ca.key', 'ca.crt', 'server.key', 'server.crt')):
        raise ValueError('Refusing to overwrite an existing certificate/key')
    try:
        ipaddress.ip_address(host)
        name = 'IP:' + host
    except ValueError:
        name = 'DNS:' + host
    (directory / 'server.ext').write_text('subjectAltName=DNS:mqtt,DNS:localhost,IP:127.0.0.1,' + name +
                                         '\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n', encoding='ascii')
    (directory / 'openssl.cnf').write_text('[req]\ndistinguished_name=dn\n[dn]\n[v3_ca]\n'
        'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n', encoding='ascii')
    commands = [
        ['req', '-config', 'openssl.cnf', '-extensions', 'v3_ca', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '365', '-subj', '/CN=SmartInventory Local CA', '-keyout', 'ca.key', '-out', 'ca.crt'],
        ['req', '-config', 'openssl.cnf', '-newkey', 'rsa:3072', '-nodes', '-subj', '/CN=' + host, '-keyout', 'server.key', '-out', 'server.csr'],
        ['x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '365', '-extfile', 'server.ext'],
    ]
    for command in commands:
        subprocess.run([executable, *command], cwd=directory, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    print('Created CA and broker certificate; distribute only ca.crt to edge machines.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--host', required=True)
    parser.add_argument('--output', default='deploy/secrets')
    parser.add_argument('--openssl', help='Path to the OpenSSL executable (auto-detected by default)')
    args = parser.parse_args()
    try:
        create(args.host, args.output, args.openssl)
    except (ValueError, OSError) as exc:
        parser.exit(1, f'Error: {exc}\n')
    except subprocess.CalledProcessError as exc:
        parser.exit(1, f'OpenSSL failed: {exc.stderr.decode(errors="replace")}\n')
