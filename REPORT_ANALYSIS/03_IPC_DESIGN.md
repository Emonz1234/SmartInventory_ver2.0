# Thiết kế IPC và IPCSIM

`launcher.main` chạy Uvicorn tại host/port cấu hình. `api.py` nối router operator, cabinet, inventory, telemetry, dashboard, và cung cấp frontend build. Có hai đường truy cập cần phân biệt: API tích hợp bảo vệ bằng edge token và phiên người vận hành, với các yêu cầu đọc qua projection theo quyền; xem middleware để đối chiếu từng đường. UI React/TypeScript dùng chung, React Query polling; client gọi qua `api/client.ts`, phiên operator qua `operatorSession.ts`. [Sơ đồ IPC](DIAGRAMS/ipc.mmd)

| Nhóm SQLite | Mục đích |
|---|---|
| `edge_identity/revision/records/staging` | Căn cước instance; dữ liệu canonical theo dataset; tập batch chưa commit |
| `edge_outbox/operations/operation_times/command_approvals/runtime` | Bản tin cần gửi, lệnh theo id, thời điểm, quyết định cục bộ và dữ liệu runtime |
| `cabinets/racks/shelves/bins/items/item_locations`, `users` | Projection quan hệ và các bảng SQLAlchemy hiện hữu. Dữ liệu master có nguồn Server |
| `inventory_transactions`, `local_transactions`, `local_rack_state` | Lịch sử tại edge/nhật ký vận hành, bằng chứng endpoint, overlay tồn kho chưa phản ánh trong baseline |
| `environment_snapshots`, `operation_snapshots`, `breakdown_snapshots`, `hardware_rack_state` | Trạng thái và lịch sử trực tiếp từ Serial |
| `simulation_state/history/event_receipts`, `fault_occurrences`, `maintenance_acknowledgements` | Hiện trạng, khôi phục Simulation, chống lặp sự kiện và theo dõi ghi nhận lỗi |
| `local_sync_state`, `local_auth_attempts`, bảng migration | Metadata của đồng bộ, rate limit đăng nhập và version schema |

Tên vật lý, nullability, khóa và index xem [DBML IPC](DIAGRAMS/ipc.dbml). Schema thực tế hình thành từ `Store`, `local_repository.migrate`, `RecoveryService`, `FaultService`, model SQLAlchemy và `ensure_schema`. `Store.transaction` dùng SQLite `BEGIN IMMEDIATE`; PRAGMA ràng buộc FK, WAL, busy timeout và synchronous xem [store](../ipc_core/store.py#L46), [database](../ipc_core/app/database/database.py#L25). Các SQL trong `IPCSIM/data` cần xem như đầu vào tham chiếu cũ khi so với init runtime.

## Vận hành

- **Danh tính**. `operator_api.login` ưu tiên tích hợp Server khi có thể, danh tính online được tái kiểm tra qua `operator_identity`; fallback dùng auth record và hash đồng bộ. Phiên cục bộ gắn với danh tính, router kiểm quyền và projection giới hạn phạm vi thiết bị/cabinet. `AuthService` dùng bộ hash Django và danh sách deny cục bộ cho một số trường hợp mất quyền đã biết. [Operator API](../ipc_core/operator_api.py#L58), [AuthService](../ipc_core/auth_service.py#L19).
- **Lệnh Server**. Runtime xác thực envelope và địa chỉ, kiểm tra revision, TTL, lease/sync, hardware gate hoặc khả dụng Simulation. Một số lệnh vào `edge_command_approvals`; approve có đường gửi Serial, reject báo kết quả. `Store.execute` chống lặp theo command ID và body; ghi `uncertain` trước phát Serial, đổi `sent` sau khi hàm gửi trả về. Giữ `uncertain` khi có thể đã ghi một phần, thay vì tự lặp chuyển động. [Runtime](../ipc_core/runtime.py#L168), [Store](../ipc_core/store.py#L263).
- **Điều khiển trực tiếp**. `operator_api.device_command` kiểm phiên/quyền, khả năng cục bộ và action. `SerialManager` khóa theo manager, khóa pending OPEN/CLOSE theo địa chỉ. `GroupSerialManager` định tuyến nhóm Simulation theo địa chỉ; đây là multiplex nhiều liên kết, khác với hàng đợi điều khiển bên simulator. [Route](../ipc_core/operator_api.py#L193), [SerialManager](../ipc_core/app/serial/serial_manager.py#L35).
- **PUT/PICK cục bộ**. `TransactionService.start` kiểm quyền, key, revision, active workflow/lệnh Server, rack/bin/item và tồn/sức chứa. Ghi intent trước Serial. Người vận hành xác nhận/chọn hoàn tất; xác thực evidence endpoint, hỗ trợ giữ mở hoặc đóng theo luồng, rồi áp overlay và mở đối soát. Cơ chế phục hồi đối chiếu trạng thái cơ khí cho workflow đang dang dở. [TransactionService](../ipc_core/transaction_service.py#L24).
- **Giám sát và restart**. Listener tách, parse và cập nhật Runtime; hardware poll PING/STATUS và phát lỗi timeout. RecoveryService giữ trạng thái/sự kiện Simulation, FaultService theo dõi occurrence và ghi nhận bảo trì. Khi khởi động, khôi phục lịch sử, tái lập Serial/MQTT và đối chiếu dữ liệu lưu với trạng thái mới; key/intent lưu bền giúp tránh phát lại mù. [Runtime](../ipc_core/runtime.py#L516), [listener](../ipc_core/app/serial/listener.py#L22), [Recovery](../ipc_core/recovery_service.py).
