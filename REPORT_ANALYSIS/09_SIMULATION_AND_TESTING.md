# Simulation, emulator và kiểm thử

`Simulation/main.py` dựng giao diện Qt cho nhóm tủ, dùng `MasterCom` để nhận lệnh, mô phỏng mẫu môi trường và đổi trạng thái, `GapMovementController` mô hình cơ học. Các injection gồm lỗi/blocked rack và trạng thái vị trí còn/mất tin cậy; UI/Virtual Master phát snapshot và theo dõi resume, abort, home recovery. `Simulation/topology.py` cho 22 nhóm sáu giá. Tách process và đường Serial cho nhiều instance qua `tools/create_ipcsim_instance.py`, kịch bản [TEST_TWO_IPCSIM](../docs/TEST_TWO_IPCSIM.md).

IPCSIM là edge chạy app chung với IPC nhưng dùng adapter số hoặc control JSON, có phục hồi Simulation và có thể multiplex cổng theo nhóm. IPC dùng hardware adapter, status cảm biến/limit và gate HARDWARE_ENABLED. `tests/serial_peer.py` và adapter/browser fixtures đóng vai đối tác emulated cho một số kịch bản phần cứng. `legacy/physical_prototype` là prototype riêng. [V2 phần cứng](../ESP32/README.md#6-tham-chiếu-giao-thức-v2).

## Điều khiển khe và giao thức ảo

`GapMovementController` mô hình sáu giá không đổi thứ tự trong bảy slot, một khe. Reset đặt trạng thái theo `reset()`. `move_gap_to` và `_plan_positions` lập các bước di chuyển đến khe yêu cầu; `advance` tích phân quãng đường theo elapsed/speed và ngắt khi blocked hoặc lỗi; cơ khí chỉ xử lý bước đang hoạt động. OPEN, CLOSE/HOME và VENTILATE có mục tiêu khác nhau; VENTILATE phân bố khe giữa các giá. `enqueue` giữ lệnh theo queue, `_start_next_command` lấy kế tiếp và ghi event tiến trình. `resume/abort/home_recovery` kiểm fault_id, độ tin cậy vị trí và xác nhận theo đường phục hồi. [Mã điều khiển](../Simulation/gap_controller.py).

`SimulationAdapter.encode` phát `0|<address>|<action>` với 0 LIGHT, 1 OPEN, 2 CLOSE, 3 VENTILATE, 4 HOME, 5 LIGHT_OFF. `RecoveryService` gửi thêm điều khiển JSON theo nhóm để query/recover/stop và theo dõi snapshot có request/fault context. `MasterCom` tạo JSON telemetry/operation/breakdown, có `SIMSTT|` với dữ liệu base64/zlib cho snapshot; edge giới hạn giải nén 65536 byte. Adapter chọn theo DEVICE_TYPE. [Adapter](../ipc_core/adapters.py#L6), [MasterCom.control](../Simulation/virtual_serial/virtual_master_controller.py#L313), [RecoveryService.send](../ipc_core/recovery_service.py#L52).

## Danh mục kiểm thử

Danh mục tệp và testcase khai báo tại [TEST_CATALOG](TEST_CATALOG.md). Nhóm kiểm chứng:

- **Server**. Migration, bootstrap, account/session/role, console, assignment, stock/operation, offline, worker, backpressure, process integration.
- **Edge**. API, crash/restart, projection và revision, local workflow, RBAC, lỗi và lịch sử, parser/transport Serial, ESP32 command path.
- **Simulation**. Gap planning, ventilation, fault/recovery, GUI, i18n và tách instance.
- **Browser/harness**. Dashboard, kho, thiết bị, phân quyền, lỗi và quá trình vận hành. `esp32_ui_browser.cjs` đang xung đột merge.
- **Tiện ích**. `tools/ui_test_server.py`, `tools/render_simulation.py`, bộ kiểm tra localization và demo. Seed/reset không phải dữ liệu đo.

`test-results/` chứa ảnh giao diện. Danh mục không phát hiện báo cáo pass/fail dạng log/JSON ở đó. Screenshot và assertion trong mã mô tả hiện vật/kỳ vọng riêng, thiếu run metadata để kết luận lần chạy tương ứng. Lần phân tích không chạy suite tích hợp, không mở cổng Serial/broker thật. Kiểm chứng schema trong DB bộ nhớ là thao tác phân tích riêng.

## Kịch bản và phép đo còn thiếu

| Kịch bản đề xuất | Thu thập |
|---|---|
| Reconnect/restart trong từng bước OPEN/CLOSE tại một rig kiểm soát | Timestamp command, ACK, endpoint, lỗi, state sau restart; ghi phiên bản firmware/commit và cấu hình |
| Lệnh trùng, lost PUBACK, mất app ACK, delta sai thứ tự hoặc thiếu batch | UID/correlation, revision trước/sau, số lần Serial write, ledger count, hash snapshot |
| Mất link và xung đột offline | Overlay edge, journal sequence, Server stock, conflict reason, khả năng phục hồi sau re-enable |
| Kiểm liên động | Thời gian phát hiện và dừng, quãng dừng, điểm đo IR, điện áp/tải, reset và false trigger, phân biệt test mô phỏng với test bench |
| Quy mô mục tiêu | Số Device, cấu hình nhóm, session đồng thời, p50/p95/p99 độ trễ, backlog, load DB, CPU/RAM, tỷ lệ lỗi |

Simulation xác minh luồng phần mềm với mô hình giả lập và evidence kiểm thử. Đo tín hiệu điện, hành trình/độ trễ cơ thật và mức an toàn cần thực nghiệm phần cứng độc lập.
