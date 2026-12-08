# Thông số kỹ thuật

Các giá trị dưới đây là mặc định khai báo hoặc cấu hình thiết kế. Không có giá trị đã đo trong lần khảo sát. Trích xuất vị trí các khai báo liên quan xem [SPECIFICATION_INDEX](SPECIFICATION_INDEX.md).

| Thông số | Giá trị và đơn vị | Căn cứ |
|---|---|---|
| Mục tiêu đồ án | 126 giá / 21 nhóm | Yêu cầu đề tài |
| Topology Simulation | 22 nhóm, 6 giá mỗi nhóm, địa chỉ 1–132 | `Simulation/topology.py:2–3` |
| Firmware | 1 Master local + 2 Slave, địa chỉ 1–3 | `ESP32/master_serial_01/src/main.cpp:43,472`, `master_network.h:22–31` |
| Stack Python trong lock | Django 5.2.17, FastAPI 0.141.1, SQLAlchemy 2.0.54, paho-mqtt 2.1.0, pyserial 3.5, psycopg 3.3.6, uvicorn 0.53.0, pytest 9.1.1 | `requirements.lock.txt`; IPC/IPCSIM cùng requirements |
| Stack web | Server React ^18.3.1; IPCSIM React ^18.2.0, MUI ^5.14.0, TS ^5.6.3; Vite ^8.0.16 hai frontend | Hai `package.json`, các range manifest |
| Runtime và firmware | PostgreSQL 16, Mosquitto 2; PyQt6 >=6.4,<7; espressif32/Arduino esp32dev | `deploy/compose.yaml`, `Simulation/requirements.txt`, PlatformIO ini |
| MQTT | TLS mặc định edge, port 8883, MQTT 3.1.1, QoS 1, 20 s keepalive, reconnect 1..30 s | `ipc_core/mqtt_client.py`, `runtime.py:564`, `Server/inventory/mqtt.py:180–215` |
| Heartbeat và lease | 10 s nominal, lease 35 s, Server online 45 s | `runtime.py:589`, `mqtt.py:66`, `services.py:128` |
| Hello/pull | hello retry khoảng 5 s, refresh 60 s; pull >15 s; replay backoff theo retry_count, công thức `min(60,2**min(retry_count,5))` | `ipc_core/sync_service.py:36–61` |
| Server command/worker | TTL 30 s, Outbox eligible lại sau 5 s, loop 1 s, PUBACK wait 3 s, edge 2 s, không thấy retry cap toàn cục | `services.py:371`, `mqtt.py:229–270`, `runtime.py:579` |
| Sync payload | 200 records/batch, IPC nhận tối đa 10000 batch, decode tối đa 2000000 byte | `services.py:75`, `ipc_core/store.py:154`, `ipc_core/protocol.py:57` |
| USB Serial | Master 115200, IPC/Simulator setting mặc định chung 9600; 8N1 mặc định. Read 0.2 s, write 1 s, reconnect 3 s, command 8 s ở Settings | `main.cpp:672`, `ipc_core/app/core/config.py:14–17`, `serial_manager.py:72–75` |
| Hardware poll | Ping >2 s, heartbeat lost khi >max(10, command_timeout+2) s; chunk 4096 byte, buffer 8192 byte | `serial_manager.py:176–211` |
| TCP Master–Slave | 3333, 2 slot, frame buffer 160 byte, ping 1500 ms, Slave timeout 6000 ms, retry 3000 ms, connect 500 ms | `master_network.h:22–31`, `slave_firmware.h:25–28,270` |
| Servo/ngưỡng GPIO | Xem giá trị PWM, pin, DHT và MQ-2 theo node | [Phần cứng](08_HARDWARE_AND_SAFETY.md) |
| Move timeout | Master 5000 ms, Slave 7000 ms, 9000 ms mỗi bước chuỗi | `main.cpp:39,78`, `slave_firmware.h:25` |
| Simulation | 7 slot, pitch và hành trình mô hình 100 mm, tọa độ 0..600 mm, tốc độ 20/25/33 mm/s, ventilation gap 100/5 mm | `Simulation/gap_controller.py:9–19` |
| Simulation monitor | ENV 10 s, OPR 0.1 s, timeout Serial read 0.05 s, write 2 s | `Simulation/virtual_serial/virtual_master_controller.py:20–27,86–87` |
| UI Server | Poll session/overview 10 s; lệnh 2 s; một số bản ghi 5 s | `Server/frontend/src/main.jsx:417,504,1750`, `RackCommands.jsx:34` |
| UI IPCSIM | Health/cabinet 2 s, workflow có nhánh 0.5/1 s, lịch sử thường 3/5 s, môi trường live 30 s | `System.tsx:11`, `CabinetDetail.tsx:73–111`, `InventoryWorkspace.tsx:141–199`, `Environment.tsx:33–34` |
| Edge DB và fault | busy_timeout 30000 ms, repeated fault 3 lần/30 phút mặc định, telemetry live 15 s, breakdown 30 s | `database.py:30`, `config.py:30–31`, `app/api/cabinet.py:20–21` |

Cấu hình instance có thể override các Settings. Không lấy version khóa Python làm suy luận về runtime đang cài trên mọi thiết bị hoặc build firmware trên board.
