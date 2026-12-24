"""Cầu nối TCP thay cho cặp COM ảo: nhóm n dùng socket://127.0.0.1:(7100 + n) ở cả IPCSIM và Simulation."""
import asyncio
from contextlib import suppress
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from Simulation.topology import GROUP_COUNT

BASE_PORT = 7100


def link():
    """Một nhóm: chuyển byte giữa hai đầu; đầu kia chưa nối thì bỏ dữ liệu, như cặp COM."""
    ends = []

    async def handle(reader, writer):
        if len(ends) == 2:
            writer.close()
            return
        ends.append(writer)
        try:
            with suppress(ConnectionError):
                while data := await reader.read(4096):
                    for end in list(ends):
                        if end is not writer:
                            with suppress(ConnectionError):
                                end.write(data)
                                await end.drain()
        finally:
            ends.remove(writer)
            writer.close()

    return handle


async def main():
    servers = [await asyncio.start_server(link(), '127.0.0.1', BASE_PORT + group)
               for group in range(1, GROUP_COUNT + 1)]
    print(f'Serial bridge: 127.0.0.1:{BASE_PORT + 1}-{BASE_PORT + GROUP_COUNT}', flush=True)
    await asyncio.gather(*(server.serve_forever() for server in servers))


if __name__ == '__main__':
    with suppress(KeyboardInterrupt):
        asyncio.run(main())
