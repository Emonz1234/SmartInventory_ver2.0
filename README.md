# Smart Inventory System

Architecture: **Server ↔ IPC/IPCSIM ↔ Hardware/Simulation**.

Server quản lý kho tập trung; IPC/IPCSIM đồng bộ qua MQTT, giữ database cục bộ và giao tiếp thiết bị qua Serial. Dữ liệu REAL và SIMULATION được phân biệt trong hệ thống.

## First installation

Xem [docs/FIRST_TIME_CONFIG.md](docs/FIRST_TIME_CONFIG.md).

## Normal startup

Xem [docs/start_up_roles.md](docs/start_up_roles.md).

## Main components

Luồng lệnh, trạng thái và bản tin: [bản đồ dự án](docs/BAN_DO_DU_AN.md).

- `Server/`: Django/PostgreSQL, React console, MQTT worker.
- `ipc_core/`: runtime, SQLite, API, offline/sync và Serial dùng chung.
- `IPC/`: launcher cho Hardware; `IPCSIM/`: launcher và React UI cho edge.
- `Simulation/`: PyQt simulator, 22 nhóm × 6 rack.
- `ESP32/`: firmware Master, Slave. Cấu hình và cách nạp nằm trong [hướng dẫn ESP32](ESP32/README.md); bộ chuyển đổi khung Serial phía IPC ở `ipc_core/adapters.py`.
- `deploy/`: Docker Compose, Nginx, Mosquitto ACL/TLS.

ESP32 dùng USB Serial V2. Hai build `master_test` và `master` giữ khóa chuyển động `MONITOR` trong quá trình xác minh phần cứng.
