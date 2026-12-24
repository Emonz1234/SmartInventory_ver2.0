# Smart Inventory

Phần mềm điều khiển và giám sát hệ thống lưu trữ thông minh: các giá di động do ESP32 hoặc Simulation điều khiển, tồn kho chính thức nằm ở Server. Trả lời và viết tài liệu bằng tiếng Việt.

## Hệ thống gồm những phần nào

```text
Trình duyệt -> Server (Django, PostgreSQL, console React)
                 | MQTT/TLS qua worker riêng
      +----------+-----------+
     IPC (cổng 8002)      IPCSIM (cổng 8000)      <- cùng lõi ipc_core, SQLite, UI /ui/
      | USB Serial V2        | Serial ảo
     ESP32 Master         Simulation (PyQt6, 22 nhóm x 6 giá)
      | Wi-Fi TCP
     ESP32 Slave
```

- IPC và IPCSIM chạy cùng mã, khác nhau ở `DEVICE_TYPE`. Sửa `ipc_core/` là ảnh hưởng cả hai.
- Server giữ tồn kho chính thức. Edge giữ bản sao và nhật ký giao dịch để làm việc khi mất kết nối.

| Thư mục | Nội dung |
|---|---|
| `Server/inventory/` | Nghiệp vụ, API, MQTT worker, quyền, đối soát |
| `Server/frontend/` | Console React (JSX) |
| `ipc_core/` | Lõi chung của IPC và IPCSIM |
| `IPC/`, `IPCSIM/` | Tệp khởi chạy và `.env`; `IPCSIM/frontend/` là UI dùng chung cho cả hai |
| `Simulation/` | Mô phỏng giá di động |
| `ESP32/` | Firmware Master, Slave và mã chung `common/` |
| `tests/` | Test lõi edge, Simulation và giao diện |
| `deploy/`, `tools/` | Docker Compose, chứng chỉ, công cụ cấu hình |
| `docs/` | Kiến thức lâu dài và hướng dẫn |

## Đọc gì trước khi dò mã

Không đọc lại toàn bộ dự án. Mở đúng một tài liệu theo nhu cầu, rồi mở file trong bảng ở mục sau.

| Cần biết | Đọc |
|---|---|
| Lỗi đã biết, quyết định đã chốt, phần chưa làm | `docs/TRANG_THAI.md` (đọc khi bắt đầu một việc) |
| Hàm, trạng thái, bản tin MQTT, khung Serial | `docs/BAN_DO_DU_AN.md` |
| Nguyên tắc, dữ liệu, đồng bộ, thông số | `docs/THIET_KE.md` |
| Cài đặt, chạy, sự cố | `docs/VAN_HANH.md` |
| Quyền | `docs/PHAN_QUYEN.md` |
| Firmware, đấu nối | `ESP32/README.md` |

Ba file `docs/server_*` là tài liệu tham khảo dài của phần Server, chỉ mở khi cần sơ đồ hoặc lược đồ SQL.

Mã khác tài liệu thì tin mã, và sửa tài liệu trong cùng commit. Không tạo thêm file báo cáo hoặc hướng dẫn mới; bổ sung vào các file trên.

## Muốn sửa gì thì mở file nào

| Muốn sửa | Mở | Test |
|---|---|---|
| Phê duyệt lệnh tại IPC | `IPCSIM/frontend/src/components/CommandApprovalDialog.tsx`; `ipc_core/runtime.py` (`needs_approval`, `hold_command`, `decide_approval`) | `tests/test_edge_runtime.py`; `Server.inventory.tests`; build UI edge |
| Điều khiển giá trên UI edge | `IPCSIM/frontend/src/components/RackOperationPanel.tsx`, `IPCSIM/frontend/src/pages/CabinetDetail.tsx`; `ipc_core/operator_api.py` (`device_command`) | `tests/test_esp32_commands.py`, `tests/test_operator_rbac.py`, `tests/esp32_ui_browser.cjs` |
| Nhập, xuất tại IPC | `IPCSIM/frontend/src/pages/InventoryWorkspace.tsx`; `ipc_core/transaction_service.py` | `tests/test_inventory_workflow.py`, `tests/test_esp32_workflow.py` |
| Giao tiếp Serial | `ipc_core/adapters.py`, `ipc_core/app/serial/serial_manager.py` | `tests/test_esp32_adapter.py`, `tests/test_serial_transport.py` |
| Dữ liệu và quyền trên UI edge | `ipc_core/operator_projection.py`, `ipc_core/operator_api.py` | `tests/test_operator_*.py` |
| Đồng bộ và đối soát | `ipc_core/sync_service.py`, `ipc_core/store.py`; `Server/inventory/offline.py`, `mqtt.py` | `tests/test_edge_runtime.py`; `Server.inventory.test_offline` |
| Lệnh từ Server | `Server/inventory/services.py` (`create_operation`, `confirm_operation`, `expire_operations`) | `Server.inventory.tests`, `test_server_commands` |
| Ghi nhận tồn kho trực tiếp | `Server/inventory/stock.py` (`transact`) | `Server.inventory.tests`, `test_concurrency` |
| Vai trò và quyền | `Server/inventory/permissions.py`, `docs/PHAN_QUYEN.md` | `Server.inventory.test_rbac`, `test_roles` |
| Môi trường, cảnh báo | `Server/inventory/monitoring.py`; `ipc_core/fault_service.py` | `tests/test_fault_occurrences.py`; `Server.inventory.test_overview` |
| Chuyển động và phục hồi mô phỏng | `Simulation/gap_controller.py`, `Simulation/virtual_serial/virtual_master_controller.py`; `ipc_core/recovery_service.py` | `tests/test_gap_*.py`, `tests/test_simulation*.py`, `tests/test_ventilation.py` |
| Firmware | `ESP32/README.md`, `ESP32/master/src/`, `ESP32/common/` | `pio run -e <env>` (chỉ build) |
| Cấu hình edge | `ipc_core/app/core/config.py`, `IPC/.env.example`, `IPCSIM/.env.example` | `tools/check_configuration.py` |

Tên dễ nhầm:

- Có hai `TransactionService`. Bản nghiệp vụ là `ipc_core/transaction_service.py`; `ipc_core/app/services/inventory/transaction_api_service.py` là lớp cũ, chỉ `ipc_core/app/api/inventory.py` dùng.
- `ESP32/slave` dùng cho mọi Slave, mã nằm ở `ESP32/common/`; chọn giá bằng env `slave_2` đến `slave_6`.
- Dữ liệu trong `dist/` là bản build, không sửa tay.

## Lệnh chạy và kiểm tra

Cài đặt và khởi động hệ thống: `docs/VAN_HANH.md`.

Chạy PowerShell tại thư mục gốc:

```powershell
.venv\Scripts\python.exe -m pytest tests IPCSIM/tests -q
$env:SERVER_TEST_SQLITE = "1"; .venv\Scripts\python.exe Server/manage.py test Server.inventory --noinput
npm run build --prefix IPCSIM/frontend
npm run build --prefix Server/frontend
```

Dùng skill `kiem-tra` để chọn đúng test, chạy song song và so với kết quả nền, vì một số test đang lỗi từ trước.

## Cách làm việc

1. **Nghĩ trước khi viết.** Nêu giả định. Có nhiều cách hiểu thì trình bày, không tự chọn ngầm. Có cách đơn giản hơn thì nói. Không rõ thì hỏi.
2. **Đơn giản trước.** Viết ít mã nhất đủ giải quyết yêu cầu. Không thêm chức năng, lớp trừu tượng, tùy chọn cấu hình hoặc xử lý lỗi cho tình huống không thể xảy ra.
3. **Sửa đúng chỗ.** Mỗi dòng thay đổi phải gắn với yêu cầu. Theo kiểu viết sẵn có, không dọn mã xung quanh. Chỉ bỏ import, biến, hàm do chính thay đổi của mình làm thừa; mã thừa có từ trước thì báo, không xóa.
4. **Có tiêu chí hoàn thành.** Sửa lỗi thì viết test tái hiện trước rồi làm cho test đạt. Việc nhiều bước thì nêu kế hoạch ngắn, mỗi bước kèm cách kiểm tra. Báo đúng những gì đã chạy, kể cả test không đạt.

## Git

- Viết commit theo `docs/QUY_TAC_COMMIT.md`: `feat`, `fix`, `docs` hoặc `chore`; tiếng Việt; 2–3 dòng; mỗi commit một mục đích.
- Chỉ commit sau khi test liên quan không có lỗi mới. Chỉ push khi được yêu cầu.

## Không được làm

- Không đưa mật khẩu, token, chứng chỉ, file `.env` hoặc địa chỉ máy vào commit. Repo công khai.
- Không nạp firmware, không gửi lệnh làm thiết bị thật chuyển động nếu chưa được yêu cầu rõ.
- Không đổi `AutomaticMovementEnabled` hoặc gán chân GPIO khi chưa có xác nhận đấu nối và E-Stop.
- Không chạy lệnh xóa hoặc đặt lại cơ sở dữ liệu, gồm `tools/reset_development.ps1`.
- Không thêm đường tắt cho phép edge tự cập nhật tồn kho chính thức của Server.
