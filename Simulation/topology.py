"""Actual simulator topology. Storage compartments are not defined by Serial firmware."""
GROUP_COUNT = 22
RACKS_PER_GROUP = 6
# tools/serial_bridge.py serves group n at socket://127.0.0.1:(BASE_PORT + n).
BASE_PORT = 7100
