# Smart Inventory

Phần mềm điều khiển và giám sát hệ thống lưu trữ thông minh: **Server ↔ IPC/IPCSIM ↔ ESP32/Simulation**. Server giữ tồn kho chính thức. IPC và IPCSIM giữ cơ sở dữ liệu cục bộ, đồng bộ qua MQTT và giao tiếp thiết bị qua Serial.

| Thư mục | Nội dung |
|---|---|
| `Server/` | Django, PostgreSQL, console React, MQTT worker |
| `ipc_core/` | Lõi chung của IPC và IPCSIM |
| `IPC/`, `IPCSIM/` | Tệp khởi chạy; `IPCSIM/frontend/` là giao diện dùng chung |
| `Simulation/` | Mô phỏng 22 nhóm × 6 giá |
| `ESP32/` | Firmware Master, Slave |
| `deploy/`, `tools/` | Docker Compose, chứng chỉ, công cụ cấu hình |
| `tests/` | Test lõi, mô phỏng và giao diện |

| Cần gì | Đọc |
|---|---|
| Cài đặt, chạy, xử lý sự cố | [docs/VAN_HANH.md](docs/VAN_HANH.md) |
| Nguyên tắc thiết kế, dữ liệu, thông số | [docs/THIET_KE.md](docs/THIET_KE.md) |
| Hàm, trạng thái, bản tin của từng luồng | [docs/BAN_DO_DU_AN.md](docs/BAN_DO_DU_AN.md) |
| Đã xong gì, còn lỗi gì, đã quyết định gì | [docs/TRANG_THAI.md](docs/TRANG_THAI.md) |
| Vai trò và quyền | [docs/PHAN_QUYEN.md](docs/PHAN_QUYEN.md) |
| Firmware, đấu nối, giao thức Serial | [ESP32/README.md](ESP32/README.md) |
