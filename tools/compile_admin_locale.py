"""Compile our small, singular-message admin catalog without external msgfmt.

Only the supplemental catalog is handled; Django supplies the full built-in
catalogs. Reject unsupported PO features rather than silently dropping them.
"""
import ast
from pathlib import Path
import struct


def compile_catalog(path):
    messages = {}
    key, value, section = None, '', None
    for line in path.read_text(encoding='utf-8').splitlines() + ['']:
        line = line.strip()
        if not line:
            if key is not None:
                messages[key] = value
            key, value, section = None, '', None
        elif line.startswith('#'):
            continue
        elif line.startswith('msgid '):
            key, section = ast.literal_eval(line[6:]), 'key'
        elif line.startswith('msgstr '):
            value, section = ast.literal_eval(line[7:]), 'value'
        elif line.startswith('"') and section:
            if section == 'key':
                key += ast.literal_eval(line)
            else:
                value += ast.literal_eval(line)
        else:
            raise ValueError(f'Unsupported PO syntax: {line}')
    keys = sorted(messages)
    offset = 28 + len(keys) * 16
    original, translated, ids, strings = [], [], b'', b''
    for key in keys:
        data = key.encode('utf-8')
        original.append((len(data), offset + len(ids)))
        ids += data + b'\0'
    offset += len(ids)
    for key in keys:
        data = messages[key].encode('utf-8')
        translated.append((len(data), offset + len(strings)))
        strings += data + b'\0'
    header = struct.pack('<7I', 0x950412de, 0, len(keys), 28, 28 + len(keys) * 8, 0, 0)
    tables = b''.join(struct.pack('<2I', *entry) for entry in original + translated)
    path.with_suffix('.mo').write_bytes(header + tables + ids + strings)
    return len(keys) - 1


if __name__ == '__main__':
    path = Path(__file__).resolve().parents[1] / 'Server/locale/vi/LC_MESSAGES/django.po'
    print(f'Compiled {compile_catalog(path)} supplemental Django admin translations.')
