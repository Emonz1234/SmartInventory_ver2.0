"""Two IPCSIM instances: IPCSIM01 serves groups 1-11 (addresses 1-66), IPCSIM02 groups 12-22 (67-132)."""
import json
from types import SimpleNamespace
from unittest.mock import Mock
import pytest
from Simulation.virtual_serial.virtual_master_controller import MasterCom
from ipc_core.adapters import SimulationAdapter
from ipc_core.app.serial.serial_manager import GroupSerialManager
from ipc_core.recovery_service import RecoveryService
from ipc_core.store import Store


def instance(tmp_path, identity, groups, sims):
    """Edge store synced with the owned racks only, one Serial link per owned group."""
    store = Store(tmp_path / f'{identity}.db', identity, 'IPCSIM')
    with store.transaction() as db:
        for address in range((groups.start - 1) * 6 + 1, (groups.stop - 1) * 6 + 1):
            record = {'key': f'rack:{address}', 'kind': 'rack', 'data': {'id': address, 'rack_code': str(address)}}
            db.execute('INSERT INTO edge_records VALUES(?,?,?)', (identity, record['key'], json.dumps(record)))
    links = {g: SimpleNamespace(connected=g in sims, send=(lambda raw, s=sims.get(g): s.determine_operationInformation(raw)))
             for g in groups}
    return RecoveryService(store, SimpleNamespace(links=links, connected=True))


def deliver(sim, service):
    sim.publish_state()
    while not sim.messages.empty():
        message = SimulationAdapter().parse(sim.messages.get_nowait())
        if message.msg_type == 'simulation_state':
            service.receive(message.payload)


def online(service):
    return {s['cabinet_index'] for s in service.states() if s['online']}


def test_each_instance_owns_its_groups_and_rejects_the_others(tmp_path):
    sim1, sim12, sim22 = MasterCom(0, port=''), MasterCom(11, port=''), MasterCom(21, port='')
    first = instance(tmp_path, 'IPCSIM01', range(1, 12), {1: sim1})
    second = instance(tmp_path, 'IPCSIM02', range(12, 23), {12: sim12, 22: sim22})
    assert first.groups() == list(range(1, 12))
    assert second.groups() == list(range(12, 23))
    for service, sims in ((first, (sim1,)), (second, (sim12, sim22))):
        service.poll()
        for sim in sims:
            deliver(sim, service)
    assert online(first) == {1}
    assert online(second) == {12, 22}
    # A frame for group 1 can never be accepted by IPCSIM02, nor group 12 by IPCSIM01.
    sim1.publish_state()
    foreign = SimulationAdapter().parse(sim1.messages.get_nowait()).payload
    with pytest.raises(ValueError, match='outside local assignment'):
        second.receive(foreign)
    sim12.publish_state()
    foreign = SimulationAdapter().parse(sim12.messages.get_nowait()).payload
    with pytest.raises(ValueError, match='outside local assignment'):
        first.receive(foreign)
    assert online(first) == {1} and online(second) == {12, 22}


def test_losing_one_link_or_instance_leaves_the_other_online(tmp_path):
    sim1, sim12, sim22 = MasterCom(0, port=''), MasterCom(11, port=''), MasterCom(21, port='')
    first = instance(tmp_path, 'IPCSIM01', range(1, 12), {1: sim1})
    second = instance(tmp_path, 'IPCSIM02', range(12, 23), {12: sim12, 22: sim22})
    for service, sims in ((first, (sim1,)), (second, (sim12, sim22))):
        service.poll()
        for sim in sims:
            deliver(sim, service)
    second.serial.links[12].connected = False
    second.poll()
    assert online(second) == {22}
    first.lost()  # whole IPCSIM01 instance stops
    assert online(first) == set()
    assert online(second) == {22}
    second.serial.links[12].connected = True  # reconnect group 12
    second.last_poll.clear()
    second.poll()
    deliver(sim12, second)
    assert online(second) == {12, 22}


def test_group_serial_routes_global_addresses_67_to_132():
    manager = GroupSerialManager({12: 'port-12', 22: 'port-22'})
    manager.links = {12: Mock(connected=True), 22: Mock(connected=True)}
    manager.send_domain({'action': 'OPEN', 'address': 67})
    manager.send_domain({'action': 'OPEN', 'address': 132})
    manager.links[12].send_domain.assert_called_once_with({'action': 'OPEN', 'address': 67})
    manager.links[22].send_domain.assert_called_once_with({'action': 'OPEN', 'address': 132})
    for address in (1, 66, 73):  # groups 1, 11 and unconfigured 13
        with pytest.raises(ConnectionError):
            manager.send_domain({'action': 'OPEN', 'address': address})
