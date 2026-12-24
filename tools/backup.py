"""Back up the Server PostgreSQL or an edge SQLite database, and prove the backup restores.

    python tools/backup.py server runtime/backup/server.dump
    python tools/backup.py edge IPC/runtime/IPC01.sqlite3 runtime/backup/IPC01.sqlite3

The Server dump is restored into a new temporary database and every table count is compared
with the source at the moment of the dump. The database in use is only read.
"""
import argparse
import json
from datetime import datetime
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools.backup_legacy import backup as backup_edge

COUNTS = """SELECT format('SELECT %L, count(*) FROM %I.%I', tablename, schemaname, tablename)
    FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename \\gexec
"""
# One transaction gives pg_dump and the counts the same view while the Server keeps writing.
DUMP = """BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot \\gset
\\setenv SNAPSHOT :snapshot
\\! pg_dump -U inventory -d inventory -Fc --snapshot="$SNAPSHOT" -f {file}
""" + COUNTS + "COMMIT;\n"


def run(*command, **kwargs):
    result = subprocess.run(command, capture_output=True, **kwargs)
    if result.returncode:
        raise SystemExit(f"{' '.join(command[:5])} failed: {result.stderr.decode(errors='replace').strip()}")
    return result.stdout.decode()


def backup_server(destination, container=None):
    destination = Path(destination).resolve()
    if destination.exists():
        raise SystemExit('Backup destination must be a new file')
    container = container or run('docker', 'compose', '--env-file', str(ROOT/'deploy/.env'),
                                 '-f', str(ROOT/'deploy/compose.yaml'), 'ps', '-q', 'postgres').strip()
    if not container:
        raise SystemExit('PostgreSQL is not running')

    def psql(database, script):
        rows = run('docker', 'exec', '-i', container, 'psql', '-U', 'inventory', '-d', database, '-qAtX',
                   '-F', ' ', '-v', 'ON_ERROR_STOP=1', input=script.encode()).splitlines()
        return {name: int(count) for name, count in (row.split(' ') for row in rows)}

    check = f'inventory_check_{datetime.now():%Y%m%d%H%M%S}'
    file = f'/tmp/{check}.dump'
    try:
        counts = psql('inventory', DUMP.format(file=file))
        run('docker', 'exec', container, 'createdb', '-U', 'inventory', check)
        try:
            run('docker', 'exec', container, 'pg_restore', '-U', 'inventory', '-d', check, '--exit-on-error', file)
            restored = psql(check, COUNTS)
        finally:
            run('docker', 'exec', container, 'dropdb', '-U', 'inventory', check)
        if not counts or restored != counts:
            raise SystemExit(f'Restored data differs from the source: {counts} / {restored}')
        destination.parent.mkdir(parents=True, exist_ok=True)
        run('docker', 'cp', f'{container}:{file}', str(destination))
    finally:
        run('docker', 'exec', container, 'rm', '-f', file)
    return {'backup': str(destination), 'restore_checked': True, 'counts': counts}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='target', required=True)
    server = commands.add_parser('server')
    server.add_argument('destination')
    server.add_argument('--container', help='PostgreSQL container, default: the one of deploy/compose.yaml')
    edge = commands.add_parser('edge')
    edge.add_argument('source')
    edge.add_argument('destination')
    args = parser.parse_args()
    report = (backup_server(args.destination, args.container) if args.target == 'server'
              else backup_edge(args.source, args.destination))
    print(json.dumps(report, indent=2))
