# Tổng quan dự án

> **Tài liệu lịch sử.** Khảo sát tại commit `fb0982e4`, trước firmware V2. Mục tiêu 21 nhóm × 6 giá = 126 giá đã được thay bằng 22 nhóm × 6 giá = 132 giá trên Simulation. Hiện trạng: [bản đồ dự án](../docs/BAN_DO_DU_AN.md).

Đề tài **Thiết kế phần mềm điều khiển, giám sát hệ thống lưu trữ thông minh**, ngành Kỹ thuật điều khiển và Tự động hóa, Đại học Bách khoa Hà Nội. Mục tiêu 21 nhóm × 6 giá = 126 giá là yêu cầu thiết kế.

## Cơ sở khảo sát

Nhánh `LD-version`, HEAD `fb0982e4c3d6e2b57428bfbad1ab63aa0cd1449a`. Nội dung được đối chiếu với working tree, gồm sửa đổi tại `ipc_core`, giao diện và tài liệu Serial. Cây `ESP32/` và `docs/firmware-design/` chưa được theo dõi tại thời điểm khảo sát. `esp32_master_serial/` đang bị xóa khỏi index. Ba đường dẫn chưa merge: `IPCSIM/frontend/src/components/RackOperationPanel.tsx`, `IPCSIM/frontend/src/pages/Dashboard.tsx`, `tests/esp32_ui_browser.cjs`. Trong quá trình khảo sát, HEAD chuyển sang `c9f12ff8`; cây ESP32 và tài liệu đã vào Git, nhưng dấu xung đột vẫn hiện diện trong ba tệp khi kiểm tra lại. Chi tiết giao diện tại các đoạn xung đột chỉ là quan sát mã đang sửa. Phân tích tĩnh, loại trừ môi trường ảo, build, thư viện đóng gói, runtime DB, backup và cấu hình chứa thông tin xác thực.

| Thành phần | Entrypoint và triển khai | Tình trạng trong cây mã |
|---|---|---|
| Server | `Server/manage.py`, `Server/wsgi.py`, `Server/settings.py`, `Server/urls.py`. Vite `Server/frontend/src/main.jsx`. Compose `deploy/compose.yaml`, frontend Nginx, migration và worker riêng | Quản lý danh mục, địa chỉ, phiên, RBAC, tồn kho, lệnh, telemetry, đối soát |
| IPC và IPCSIM | `IPC/main.py` và `IPCSIM/main.py` → `ipc_core/launcher.py` → FastAPI `ipc_core/api.py`. Dùng chung `IPCSIM/frontend/src/main.tsx`, instance có cấu hình và DB riêng | IPC dùng adapter ESP32, IPCSIM dùng adapter Simulation. Phân biệt bằng `DEVICE_TYPE` và cấu hình liên kết |
| Simulation | `Simulation/main.py`, Qt UI `simulation.ui`, lớp `MasterCom` trong `Simulation/virtual_serial/` | Mô phỏng Serial, chuyển động, lỗi và phục hồi |
| ESP32 | PlatformIO `ESP32/master_serial_01`, `slave_wifi_02`, `slave_wifi_03` → `src/main.cpp` | Master cố định tại Rack 1, số Slave theo build ba hoặc sáu Rack. [Firmware](../ESP32/README.md) |
| Emulator / tích hợp | `tests/serial_peer.py`, fixture ESP32 và harness IPCSIM, `tests/mqtt_broker.cjs`, `tools/` | Đối tác Serial/broker và harness kiểm thử. Chưa thấy project Hardware Emulator độc lập trong danh mục mã nguồn |
| Prototype | `legacy/physical_prototype` có Flask UI, serial client, rack manager và cấu hình riêng | Nhánh thử nghiệm độc lập với launcher IPC hiện tại |

Cấu hình xem `Server/.env.example`, `IPC/.env.example`, `IPCSIM/.env.example`, `Simulation/.env.example`, `deploy/.env.example`, `deploy/mosquitto*.conf`, `deploy/acl`, `deploy/nginx.conf`. Quy trình khởi tạo trong `docs/start_up_roles.md`, `docs/FIRST_TIME_CONFIG.md`; các lệnh seed/reset/import có tác động DB nên chỉ khảo sát mã. `tools/create_ipcsim_instance.py` hỗ trợ tạo instance riêng. Phiên bản ở [bảng thông số](10_TECHNICAL_SPECIFICATIONS.md).
