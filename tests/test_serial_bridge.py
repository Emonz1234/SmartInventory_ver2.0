import asyncio
import threading
import time

import pytest
import serial

from Simulation.virtual_serial.virtual_master_controller import MasterCom
from tools.serial_bridge import link


@pytest.fixture
def url():
    loop = asyncio.SelectorEventLoop()
    server = loop.run_until_complete(asyncio.start_server(link(), '127.0.0.1', 0))
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    yield f'socket://127.0.0.1:{server.sockets[0].getsockname()[1]}'
    loop.call_soon_threadsafe(server.close)
    loop.call_soon_threadsafe(loop.stop)
    thread.join(5)


def wait_for(condition):
    deadline = time.monotonic() + 5
    while not condition():
        assert time.monotonic() < deadline
        time.sleep(.01)


def test_simulation_reads_whole_frames_through_bridge(url):
    simulation = MasterCom(0, port=url)
    simulation.start()
    edge = serial.serial_for_url(url, timeout=2)
    frames = []
    simulation.determine_operationInformation = frames.append
    try:
        time.sleep(.1)
        edge.write(b'FIRST' * 100 + b'\nSECOND\n')
        wait_for(lambda: simulation.ser.in_waiting)
        time.sleep(.1)
        simulation.read_serial_once()
        assert frames == ['FIRST' * 100, 'SECOND']
        simulation._publish('OPRSTT|1|0.0|0.0|0|1|-1')
        assert edge.read_until(b'\n') == b'OPRSTT|1|0.0|0.0|0|1|-1\n'
    finally:
        edge.close()
        simulation.execute_stopRunning()


def test_bridge_refuses_third_end_and_accepts_reconnect(url):
    first, second = (serial.serial_for_url(url, timeout=2) for _ in range(2))
    time.sleep(.1)
    third = serial.serial_for_url(url, timeout=2)
    with pytest.raises(serial.SerialException):
        third.read()
    third.close()
    second.close()
    time.sleep(.1)
    second = serial.serial_for_url(url, timeout=2)
    time.sleep(.1)
    first.write(b'x')
    assert second.read() == b'x'
    first.close()
    second.close()
