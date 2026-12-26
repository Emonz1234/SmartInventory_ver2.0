# Bản đồ dự án

Tài liệu tra nhanh: lệnh đi qua những hàm nào, trạng thái đổi ở đâu, bản tin nào do ai gửi và ai xử lý. Tên file và tên hàm được dẫn trực tiếp; không dẫn số dòng vì số dòng thay đổi theo từng commit.

Sửa luồng, trạng thái hoặc bản tin thì cập nhật file này trong cùng commit.

Nguyên tắc, dữ liệu, thông số: [THIET_KE.md](THIET_KE.md). Lỗi đã biết: [TRANG_THAI.md](TRANG_THAI.md). Quyền: [PHAN_QUYEN.md](PHAN_QUYEN.md). Giao thức Serial và firmware: [ESP32/README.md](../ESP32/README.md). Sơ đồ tuần tự của Server: [server_business_sequence_diagrams.md](server_business_sequence_diagrams.md).

## 1. Lệnh từ Server đến Slave

Ví dụ với OPEN gửi từ Server tới IPC nối ESP32. Nhập, xuất (PUT, PICK) và ADJUST đi cùng đường, được gửi xuống dưới dạng OPEN.

| Bước | Nơi | Hàm | Dữ liệu ghi hoặc gửi |
|---|---|---|---|
| 1 | Console Server | `RackCommands.jsx` (OPEN, CLOSE…), `StockWizard.jsx` (PUT, PICK) | `POST /api/racks/<id>/commands` hoặc `POST /api/operations` |
| 2 | `Server/inventory/console.py`, `views.py` | `console` (`commands`), `operations` | |
| 3 | `Server/inventory/services.py` | `create_operation`: khóa thiết bị; kiểm quyền, kết nối, revision, tồn kho, sức chứa | `Operation` ở `queued` / `awaiting_device`; hạn 30 giây; `AuditLog` |
| 4 | `services.py` | `command_payload`, `queue` | `Outbox` với `command.execute` |
| 5 | `Server/inventory/mqtt.py` | `run_worker` | Topic `inventory/v1/<device>/down/command` |
| 6 | `ipc_core/runtime.py` | `Runtime.receive`: kiểm trùng, hạn, giao dịch cục bộ | |
| 6a | `runtime.py` | `needs_approval` → `hold_command`; người vận hành chọn → `decide_approval` | `edge_command_approvals`; báo `awaiting_approval` |
| 7 | `ipc_core/store.py` | `Store.execute`: đối chiếu revision, giá và địa chỉ | `edge_operations` ở `uncertain` trước khi gửi, `sent` sau khi ghi Serial |
| 8 | `runtime.py` | `Runtime.send_checked`: kiểm tra interlock | |
| 9 | `ipc_core/app/serial/serial_manager.py`, `ipc_core/adapters.py` | `SerialManager.send_domain` → `HardwareAdapter.encode` → `SerialManager.send` | `CMD <id> <rack> OPEN` |
| 10 | `ESP32/master/src/main.cpp` | `handleSerial` → `planEndpoints` (`sequence_planner.h`) → `runSequence` | `ACK` về IPC; trạng thái `Executing` |
| 11 | `master_network.h` | `command` | Khung TCP `CMD <session> <id> <rack> <OPEN hoặc CLOSE>` tới từng Slave, mỗi lần một giá |
| 12 | `ESP32/common/slave_firmware.h`, `motion_controller.h` | `handle` → `MotionController::start`, `tick` | Điều khiển servo, đọc công tắc hành trình |

Bước 6a áp dụng cho PUT, PICK, ADJUST trên cả IPC và IPCSIM; với IPC, áp dụng thêm cho mọi lệnh OPEN, CLOSE từ Server. Từ chối thì `reject_command` báo `expired` kèm `not_executed`, không ghi Serial.

Với IPCSIM, từ bước 9 lệnh đi theo đường khác: `RecoveryService.send` (`ipc_core/recovery_service.py`) → JSON `EXECUTE` → `MasterCom.control` (`Simulation/virtual_serial/virtual_master_controller.py`) → `GapMovementController.enqueue`, `advance` (`Simulation/gap_controller.py`).

Firmware đang đặt `AutomaticMovementEnabled = false` nên bước 10 từ chối OPEN, CLOSE với `UNSUPPORTED_ACTION`. STATUS, STOP, RESET vẫn dùng được.

## 2. Kết quả từ Slave về Server

| Bước | Nơi | Hàm | Dữ liệu ghi hoặc gửi |
|---|---|---|---|
| 1 | `slave_firmware.h` | `reply`, `state`, `finishActive` | `ACK`, `STATE`, `RESULT` về Master |
| 2 | `main.cpp` | `MasterNet::onFrame` → `runSequence` → `finish` (lỗi: `fail`) | `STATE`, `RESULT` về IPC; chỉ `SUCCESS` khi đủ ACK và trạng thái |
| 3 | `ipc_core/app/serial/listener.py` | `SerialListener.process` → `HardwareAdapter.parse`, `parse_text` | |
| 4 | `serial_manager.py` | `SerialManager.observe`: ghép theo ID lệnh | Thêm `hardware_command`, `command_id` |
| 5 | `runtime.py` | `record_serial` → `report_hardware_command`; IPCSIM: `report_simulation_command` | `edge_operations.result`; `events.command_result` |
| 6 | `runtime.py` | `pump` | `edge_outbox` → topic `up/events` |
| 7 | `Server/inventory/mqtt.py` | `receive` | `Operation.execution_state`, `RuntimeEvent` |
| 8a | `services.py` | `complete_command`: OPEN, CLOSE, VENTILATE, LIGHT tự ghi nhận khi thiết bị báo xong | `Operation` ở `confirmed`; `command.finalize` |
| 8b | `runtime.py` | PUT, PICK, ADJUST: người vận hành tại IPC xác nhận → `confirm_goods` | `edge_operation_confirmations`; `events.operation_confirm` |
| 8c | `services.py` | `confirm_from_edge` (kiểm tra grant, tài khoản, thiết bị, lệnh đã hoàn tất) → `confirm_operation` | `Stock`, `Ledger`, `InventoryTransaction`, `AuditLog`; `command.finalize` hoặc `ack.rejected` |
| 9 | `runtime.py` | `receive` (`command.finalize`) | `edge_operations` ở `confirmed` hoặc `failed`; trả `ack.command` |

Bản tin xác nhận chỉ rời IPC sau khi Server đã nhận `events.command_result` của lệnh đó. Bị từ chối thì người vận hành xác nhận lại được. Khi IPC không xác nhận được, người có quyền gọi thẳng `confirm_operation` trên Server.

Sau 8c, giá vẫn mở. Người vận hành tại IPC chọn giữ mở hoặc đóng tủ (`Runtime.finish_command`, IPCSIM gửi HOME, IPC gửi CLOSE); trang Server cũng có thể gửi một lệnh CLOSE riêng: `close_after_operation`.

Với IPC, Server chỉ dựa vào `events.command_result` để kết luận lệnh; `STATE` trong `events.serial` chỉ cập nhật trạng thái giá. Bản tin phải khớp `address`, `action`, `cabinet_index` của lệnh.

## 3. Nhập, xuất tại edge

Người vận hành thao tác trên UI edge, không cần Server trực tuyến.

`InventoryWorkspace.tsx` → `ipc_core/operator_api.py` (`operate`, `confirm`, `finish_operation`) → `TransactionService` (`start`, `dispatch`, `confirm`, `finish`) → `Runtime.send_checked`. Kết quả cơ khí quay về qua `observe_hardware` (IPC) hoặc `reconcile` (IPCSIM). Tồn kho cục bộ được cập nhật khi `confirm` thành công.

Đưa về Server: `SyncService.next_message` chọn giao dịch `COMPLETED` chưa đồng bộ → `events.transaction` → `offline.replay` ghi `PhysicalTransaction` và tồn kho → `ack.transaction` → `SyncService.acknowledge`. Trong lúc còn giao dịch chưa đối soát, edge không nhận snapshot mới (`LocalRepository.can_pull`).

Lệnh thiết bị trực tiếp trên UI edge: `RackOperationPanel.tsx` → `POST /api/operator/device-commands` → `operator_api.device_command` → `Store.execute_local` → `Runtime.send_checked`.

## 4. Trạng thái

### `Operation` trên Server

Trường `state`:

| Từ | Đến | Khi nào | Hàm |
|---|---|---|---|
| – | `queued` | Tạo lệnh | `create_operation` |
| `queued`, `uncertain` | `sent` | Edge báo đã ghi Serial | `mqtt.receive` |
| `queued` | `uncertain` | Edge không rõ đã ghi được hay chưa | `mqtt.receive` |
| `queued` | `expired` | Edge báo quá hạn hoặc từ chối | `mqtt.receive` |
| `expired` | `failed` | Edge khẳng định chưa thực hiện (`not_executed`) | `fail_operation` |
| `sent` | `confirmed` | Lệnh thiết bị báo `completed` | `complete_command` |
| `sent`, `uncertain` | `confirmed` | Người dùng xác nhận thành công | `confirm_operation` |
| `sent`, `uncertain`, `expired` | `failed` | Người dùng xác nhận thất bại | `confirm_operation` |
| `queued` chưa gửi, `expired` | `failed` | Quá hạn thêm 30 giây | `expire_operations` |
| `queued` đã gửi, `sent` | `uncertain` (`timeout`) | Quá hạn thêm 30 giây, chưa rõ kết quả | `expire_operations` |
| `uncertain` | `expired` | Edge báo muộn là không thực hiện | `mqtt.receive` |
| `uncertain` | `queued` (`awaiting_operator`) | Edge báo muộn là đang chờ phê duyệt | `mqtt.receive` |

`confirmed`, `failed`, `cancelled` là trạng thái kết thúc. Hiện không có hàm nào chuyển `Operation` sang `cancelled`.

Trường `execution_state`, ghi tiến độ vật lý: `awaiting_device`, `awaiting_operator` (chờ duyệt tại edge), `sent_to_serial`, `uncertain`, `expired`, `moving`, `completed`, `fault`, và kết luận khi thất bại `not_sent`, `timeout`, `rejected`. `expire_operations` bỏ qua `completed`, `fault`, `awaiting_operator`.

### `edge_operations` tại edge

| Trạng thái | Ý nghĩa |
|---|---|
| `uncertain` / `local_uncertain` | Đã ghi ý định, chưa chắc đã gửi (lệnh Server / lệnh tại edge) |
| `sent` / `local_sent` | Đã ghi Serial |
| `expired` | Quá hạn hoặc bị từ chối, chưa gửi |
| `rejected` | Lệnh tại edge bị kiểm tra an toàn từ chối |
| `confirmed`, `failed` | Server đã kết luận (`command.finalize`) |

### `local_transactions` tại edge

Trường `operation_status`, đổi trong `ipc_core/transaction_service.py`:

| Từ | Đến | Khi nào | Hàm |
|---|---|---|---|
| – | `PREPARED` | Tạo giao dịch | `start` |
| – | `AWAITING_CONFIRMATION` | Giá đã mở sẵn (chỉ IPCSIM) | `start` |
| `PREPARED` | `EXECUTING` | Trước khi ghi Serial | `dispatch` |
| `EXECUTING` | `PREPARED` | Lệnh bị kiểm tra an toàn từ chối, chưa gửi | `dispatch` |
| `EXECUTING` | `UNCERTAIN` | Lỗi ghi Serial hoặc không rõ kết quả | `dispatch`, `observe_hardware` |
| `PREPARED`, `EXECUTING`, `AWAITING_CONFIRMATION` | `UNCERTAIN` | Chương trình khởi động lại | `recover` |
| `UNCERTAIN` | `EXECUTING`, `AWAITING_CONFIRMATION` hoặc `COMPLETED` | Snapshot Simulation xác nhận trạng thái thật (chỉ IPCSIM) | `reconcile` |
| `EXECUTING` | `AWAITING_CONFIRMATION` | OPEN thành công | `observe_hardware`, `reconcile` |
| `EXECUTING` | `FAILED` | OPEN báo lỗi (IPC) | `observe_hardware` |
| `EXECUTING` | `COMPLETED` (`CLOSE_FAILED`) | Đóng giá lỗi hoặc không rõ kết quả sau khi đã xác nhận hàng hóa (IPC) | `observe_hardware`, `dispatch`, `recover` |
| `EXECUTING` | `CONFIRMED` | Lệnh đóng bị từ chối, chưa gửi; được chọn lại (IPC) | `dispatch` |
| `AWAITING_CONFIRMATION` | `UNCERTAIN` | Mất liên kết, STOP hoặc lỗi an toàn khi giá đang mở (IPC) | `observe_hardware` |
| `AWAITING_CONFIRMATION` | `CONFIRMED` | Xác nhận thành công, đã cập nhật tồn kho cục bộ | `confirm` |
| Chưa kết thúc và chưa xác nhận | `CANCELLED` | Xác nhận thất bại | `confirm` |
| `CONFIRMED` | `COMPLETED` | Chọn giữ mở, hoặc giá đã về vị trí đóng (IPCSIM) | `finish` |
| `CONFIRMED` | `PREPARED` → `EXECUTING` | Chọn đóng giá | `finish`, `dispatch` |
| `EXECUTING` | `COMPLETED` | Đóng xong | `observe_hardware`, `reconcile` |

- `phase`: `OPEN`, `OPEN_REUSED`, `CLOSE_PREVIOUS`, `DECISION`, `KEEP_OPEN`, `CLOSE`, `HOME`, `RECOVERY_HOME`, `CLOSE_FAILED`. IPC đóng giá bằng `CLOSE`, IPCSIM bằng `HOME`.
- `sync_status`: `PENDING` → `SYNCING` → `SYNCED`, hoặc `FAILED` khi Server từ chối. Mất MQTT thì `SYNCING` trở về `PENDING`.

Chỉ giao dịch `COMPLETED` được gửi về Server. Khi đóng giá lỗi sau khi đã xác nhận hàng hóa (IPC), `phase` là `CLOSE_FAILED`; `evidence` giữ kết quả OPEN và thêm `close_result`, `close_error`.

### Master ESP32

`MasterState` trong `main.cpp`: `Initializing` → `RecoveryRequired` → `Recovering` (RESET) → `Idle` → `Executing` → `Idle`. Lỗi hoặc STOP: `Stopping` → `RecoveryRequired`.

## 5. Bản tin MQTT

Topic: `inventory/v1/<device>/<up|down>/<kênh>`. Kênh là phần trước dấu chấm của tên bản tin. Khung chung và kiểm tra: `ipc_core/protocol.py` (`envelope`, `validate`). Server xử lý trong `Server/inventory/mqtt.py` (`receive`), edge xử lý trong `ipc_core/runtime.py` (`receive`).

### Edge gửi lên Server

| Bản tin | Nơi gửi | Tác dụng tại Server |
|---|---|---|
| `status.hello` | `SyncService.next_message` | Trả `status.ready` |
| `status.heartbeat` | `Runtime.pump` | Cập nhật kết nối, Serial, lỗi mô phỏng; trả `status.lease` |
| `sync.request`, `sync.error` | `SyncService.next_message` | Gửi lại delta còn thiếu hoặc `sync.full` |
| `events.operation_confirm` | `Runtime.confirm_goods` | `confirm_from_edge`: chốt lệnh hàng hóa, cập nhật tồn kho |
| `events.command_result` | `Runtime.report_command`, `hold_command`, `report_hardware_command`, `report_simulation_command` | Cập nhật `Operation` |
| `events.serial`, `telemetry.sample` | `Runtime.record_serial` | Trạng thái giá, môi trường, cảnh báo (`monitoring.py`) |
| `events.transaction` | `SyncService.next_message` | `offline.replay` |
| `ack.applied` | `Store.ack` | Ghi nhận revision edge đã áp dụng |
| `ack.command` | `Runtime.receive` | Đánh dấu `command.finalize` đã nhận |

### Server gửi xuống edge

| Bản tin | Nơi gửi | Tác dụng tại edge |
|---|---|---|
| `status.ready` | `mqtt.py` | `SyncService.handshake` |
| `status.lease` | `mqtt.py` | Gia hạn trạng thái trực tuyến và revision đích |
| `status.reconciled` | `mqtt.py` | `SyncService.reconciled` |
| `sync.full`, `sync.delta` | `services.full_snapshot`, `services.refresh` | `Store.apply` |
| `command.execute` | `services.create_operation` | Mục 1 |
| `command.finalize` | `confirm_operation`, `complete_command`, `fail_operation` | Chốt `edge_operations` |
| `command.recovery` | `services.request_recovery` | `Runtime.handle_recovery` (chỉ IPCSIM) |
| `ack.received`, `ack.rejected` | `mqtt.py` | Xóa khỏi `edge_outbox`; nếu bị từ chối thì ghi lỗi đồng bộ |
| `ack.transaction` | `mqtt.py` | `SyncService.acknowledge` |

Độ tin cậy dựa vào outbox hai phía (`Outbox`, `edge_outbox`) và ID bản tin. PUBACK của MQTT không có nghĩa là bên nhận đã xử lý. Edge gửi kết quả lệnh và xác nhận hàng hóa trước dữ liệu cảm biến, và chỉ để tối đa 50 mẫu cảm biến chờ Server phản hồi (`Store.pending`), để hàng chờ của broker không đầy sau khi mất kết nối.

## 6. Khung Serial

### ESP32, giao thức V2

Cú pháp đầy đủ và mã lỗi: [ESP32/README.md](../ESP32/README.md).

| Khung | Chiều | Nơi gửi | Nơi xử lý |
|---|---|---|---|
| `HELLO <session>` | IPC → Master | `SerialManager.connect`, `observe` | `handleSerial` |
| `PING` | IPC → Master, mỗi 1 giây | `SerialManager.poll` | `handleSerial` |
| `CMD <id> <rack> <action>` | IPC → Master | `SerialManager.send_domain` | `handleSerial` |
| `PONG`, `CAP V2 …` | Master → IPC | `handleSerial` | `parse_text`, `SerialManager.observe` |
| `ACK`, `STATE`, `ERROR`, `RESULT` | Master → IPC | `replay`, `emitState`, `fail`, `finish` | `parse_text`, `SerialManager.observe` |
| JSON `telemetry` | Master → IPC | `telemetry` (giá 1), `reportPresence` (IR từng Slave) | `HardwareAdapter.parse`, `Runtime.record_serial` |

IPC gửi STATUS cho từng giá mỗi 2 giây. Quá 5 giây không nhận PONG thì coi là mất liên kết. Quá 70 giây không có kết quả lệnh thì IPC gửi STOP và ngắt kết nối (`SerialManager.poll`). Kết quả chỉ được dùng khi khớp ID và địa chỉ của lệnh đang chờ.

### Simulation

| Khung | Chiều | Nơi xử lý |
|---|---|---|
| JSON `EXECUTE`, `REQUEST_STATE` và các lệnh phục hồi | Edge → Simulation | `MasterCom.control` |
| `0\|<address>\|<action>` (định dạng cũ) | Edge → Simulation | `MasterCom.determine_operationInformation` |
| `SIMSTT\|<JSON nén zlib, mã hóa base64>` | Simulation → edge | `RecoveryService.receive`, `TransactionService.reconcile` |
