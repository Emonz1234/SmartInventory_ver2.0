"""Create an additional, independent IPCSIM instance (own .env, SQLite DB, API port, COM port, MQTT account)."""
import argparse
import os
from pathlib import Path
import secrets
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def read_env(path):
    values = {}
    for line in path.read_text(encoding='utf-8').splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            values[key.strip()] = value.strip()
    return values


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--device-id', required=True, help='New unique DEVICE_ID, e.g. IPCSIM02')
    parser.add_argument('--api-port', required=True, type=int, help='Unique edge API/UI port, e.g. 8001')
    parser.add_argument('--serial-port', default='', help='IPCSIM end of its own virtual COM pair, e.g. COM3')
    args = parser.parse_args()

    from ipc_core.protocol import valid_id
    if not valid_id(args.device_id) or args.device_id == 'inventory-server':
        parser.error('Invalid DEVICE_ID')
    template = ROOT / 'IPCSIM' / '.env'
    if not template.is_file():
        parser.error('IPCSIM/.env is required as the template')
    target_dir = ROOT / 'IPCSIM' / 'instances' / args.device_id
    if target_dir.exists():
        parser.error(f'{target_dir} already exists')

    # Every running edge needs its own identity, API port and COM port.
    existing = [p for p in [template, ROOT / 'IPC' / '.env', *(ROOT / 'IPCSIM' / 'instances').glob('*/.env')] if p.is_file()]
    for path in existing:
        other = read_env(path)
        if other.get('DEVICE_ID') == args.device_id:
            parser.error(f'DEVICE_ID already used by {path}')
        if other.get('EDGE_API_PORT') == str(args.api_port):
            parser.error(f'EDGE_API_PORT already used by {path}')
        if args.serial_port and other.get('SERIAL_PORT', '').casefold() == args.serial_port.casefold():
            parser.error(f'SERIAL_PORT already used by {path}')

    base = read_env(template)
    values = {'DEVICE_ID': args.device_id, 'EDGE_API_PORT': str(args.api_port),
              'DB_PATH': f'runtime/{args.device_id}.sqlite3', 'SERIAL_PORT': args.serial_port,
              'SERIAL_GROUP_PORTS': '{}', 'EDGE_API_TOKEN': secrets.token_urlsafe(32)}
    if base.get('MQTT_CA'):
        # Relative paths resolve from the instance directory (see ipc_core/launcher.py).
        ca = (template.parent / base['MQTT_CA']).resolve()
        values['MQTT_CA'] = Path(os.path.relpath(ca, target_dir)).as_posix()
    if base.get('MQTT_HOST'):
        passwords = ROOT / 'deploy' / 'secrets' / 'passwords'
        if not passwords.is_file():
            parser.error('Missing deploy/secrets/passwords')
        if any(line.startswith(args.device_id + ':') for line in passwords.read_text(encoding='utf-8').splitlines()):
            parser.error(f'MQTT account {args.device_id} already exists; remove it or reuse its password manually')
        values['MQTT_PASSWORD'] = secrets.token_urlsafe(36)
        try:
            subprocess.run(['docker', 'run', '--rm', '-v', f'{passwords.parent}:/secrets', 'eclipse-mosquitto:2',
                            'mosquitto_passwd', '-b', '/secrets/passwords', args.device_id, values['MQTT_PASSWORD']], check=True)
        except (OSError, subprocess.CalledProcessError):
            parser.error('Broker password registration failed. Check Docker availability; no instance was written.')

    lines = template.read_text(encoding='utf-8').splitlines()
    lines = [f'{line.split("=", 1)[0]}={values[line.split("=", 1)[0].strip()]}'
             if '=' in line and not line.lstrip().startswith('#') and line.split('=', 1)[0].strip() in values else line
             for line in lines]
    present = {line.split('=', 1)[0].strip() for line in lines if '=' in line and not line.lstrip().startswith('#')}
    lines += [f'{key}={value}' for key, value in values.items() if key not in present]
    target_dir.mkdir(parents=True)
    env_file = target_dir / '.env'
    env_file.write_text('\n'.join(lines) + '\n', encoding='utf-8')

    compose = 'docker compose --env-file deploy/.env -f deploy/compose.yaml'
    print(f'Created {env_file.relative_to(ROOT)}')
    print('Next steps:')
    if base.get('MQTT_HOST'):
        print(f'  1. {compose} restart mqtt')
    print('  2. Server > System Configuration > Devices: as Admin, set the number of Simulation cabinets so it includes '
          f'{args.device_id} (SIMULATION_OWNERS: IPCSIM01 owns SIM-C01..C11, IPCSIM02 owns SIM-C12..C22).')
    print('     Set SERIAL_GROUP_PORTS in the new .env with one COM per owned group (IPCSIM02: keys "12".."22").')
    print(f'  3. python IPCSIM/main.py --env {env_file.relative_to(ROOT).as_posix()}')
    print(f'     UI: http://{base.get("EDGE_API_HOST", "127.0.0.1")}:{args.api_port}/ui/')
    print('  4. In Simulation (python Simulation/main.py), connect each owned group to the other end of its COM pair.')


if __name__ == '__main__':
    import sys
    sys.path.insert(0, str(ROOT))
    main()
