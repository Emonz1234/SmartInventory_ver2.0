# Thiết kế hệ thống

Những điều ít thay đổi và không nhìn ra ngay từ mã. Hàm và bản tin cụ thể: [BAN_DO_DU_AN.md](BAN_DO_DU_AN.md). Lỗi và việc đang làm: [TRANG_THAI.md](TRANG_THAI.md).

## 1. Phân chia trách nhiệm

| Thành phần | Chịu trách nhiệm | Không làm |
|---|---|---|
| Server | Danh mục, vị trí, tài khoản, quyền, tồn kho chính thức, nhật ký | Không nối trực tiếp Serial, ESP32, Simulation |
| MQTT worker | Tiến trình riêng, gửi Outbox và nhận bản tin | Không gọi từ API |
| IPC, IPCSIM | Vận hành tại chỗ, kiểm tra an toàn trước khi gửi, nhật ký giao dịch khi mất Server | Không tự sửa tồn kho chính thức |
| ESP32 Master | Lập trình tự, điều phối Slave, giám sát an toàn | Không biết hàng hóa |
| ESP32 Slave | Điều khiển một servo, đọc công tắc hành trình | Không tự quyết định trình tự |
| Simulation | Thay phần cơ khí và Serial của IPCSIM | |

IPC và IPCSIM chạy cùng mã, phân biệt bằng `DEVICE_TYPE`. Dữ liệu tách theo miền: `IPC` là REAL, `IPCSIM` là SIMULATION, không trộn với nhau.

## 2. Nguyên tắc phải giữ

1. **Chỉ Server ghi tồn kho chính thức.** Thay đổi tồn kho, sổ ghi, nhật ký và Outbox nằm trong cùng một transaction.
2. **Chuyển động xong không có nghĩa là hàng đã đổi.** Phải có người xác nhận kết quả hàng hóa.
3. **Ghi ý định trước khi gửi Serial.** Không rõ kết quả thì giữ trạng thái chưa xác định, không tự gửi lại OPEN hoặc CLOSE, kể cả sau khi khởi động lại.
4. **`RESULT` mới kết thúc một lệnh ESP32.** ACK chỉ báo đã nhận, STATE chỉ báo vị trí. Ghép theo `command_id`.
5. **PUBACK của MQTT không phải là đã xử lý.** Độ tin cậy dựa vào Outbox hai phía và mã bản tin.
6. **Gửi trùng không được áp dụng hai lần.** Dùng `request_key`, `command_id`, `transaction_id`.
7. **Kiểm tra quyền ở phía máy chủ**, ngay trước khi tác động. Ẩn nút không thay cho kiểm tra quyền.
8. **Mỗi thiết bị một lệnh đang chạy, mỗi thời điểm một giá di chuyển.**

## 3. Định danh giá

- Địa chỉ Serial: `(cabinet_index - 1) * 6 + rack_index`. IPC chỉ có tủ 1, địa chỉ 1–6. IPCSIM có tủ 1–22, địa chỉ 1–132.
- Khóa chính của `Rack` trong cơ sở dữ liệu khác địa chỉ Serial. Bản tin mang cả `rack_id` và `address`.
- Giá 1 cố định. Giá 1 và 2 dùng chung một lối đi. Mở giá `k` nghĩa là các giá di động từ `k` trở đi ở vị trí mở.

## 4. Dữ liệu

**Server** (`Server/inventory/models.py`):

| Nhóm | Bảng |
|---|---|
| Cấu trúc | `Device` → `Cabinet` → `Rack` → `Shelf` → `Bin` |
| Hàng hóa | `Category`, `Item`, `Stock` (vật phẩm × ô) |
| Lệnh và giao dịch | `Operation`, `Ledger`, `InventoryTransaction`, `PhysicalTransaction` (giao dịch edge gửi lên) |
| Truyền tin | `Outbox`, `Receipt`, `RuntimeEvent` |
| Giám sát | `RackStatus`, `EnvironmentStatus`, `Alarm`, `SystemSetting` |
| Quyền và nhật ký | `RoleDefinition`, `RolePermission`, `AuditLog` |

**IPC, IPCSIM** (SQLite, tạo trong `ipc_core/store.py`, `transaction_journal.py`, `recovery_service.py`, `fault_service.py`):

| Bảng | Nội dung |
|---|---|
| `edge_records`, `edge_revision`, `edge_staging` | Bản sao dữ liệu Server, có thể bị thay toàn bộ |
| `edge_operations`, `edge_command_approvals`, `edge_operation_confirmations`, `edge_outbox` | Lệnh, lệnh chờ phê duyệt, kết quả hàng hóa chờ Server ghi nhận, bản tin chờ gửi |
| `local_transactions` | Nhật ký nhập, xuất tại chỗ. Không xóa, không ghi đè khi đồng bộ |
| `hardware_rack_state`, `simulation_state`, `simulation_history` | Trạng thái giá gần nhất |
| `fault_occurrences`, `maintenance_acknowledgements` | Lịch sử lỗi và cảnh báo bảo trì |

## 5. Đồng bộ và làm việc khi mất kết nối

- Mỗi thiết bị có một `revision`. Dữ liệu liên quan thay đổi thì Server gửi `sync.delta`; thiếu chuỗi thì gửi `sync.full` theo lô 200 bản ghi, có mã kiểm tra.
- Server chỉ nhận lệnh mới khi thiết bị trực tuyến, đã xác nhận đúng revision và Serial đang kết nối.
- Server chỉ nhận thay đổi tồn kho trực tiếp khi IPC quản lý vị trí đang trực tuyến, trừ IPC chưa từng đồng bộ hoặc đã bị tắt.
- Khi kết nối lại: gửi giao dịch đã hoàn tất theo thứ tự → Server áp dụng hoặc báo CONFLICT → sau đó mới nhận dữ liệu mới. Một giao dịch lỗi ở đầu hàng sẽ giữ các giao dịch sau.

## 6. Xác thực tại IPC

- Có Server: kiểm tra tài khoản trực tiếp qua `SERVER_URL`. Server từ chối thì từ chối, không chuyển sang chế độ ngoại tuyến. Chỉ lỗi mạng mới được dùng dữ liệu đã đồng bộ.
- Mất Server: dùng tài khoản và quyền đã đồng bộ, kèm chữ ký của Server (`grant`). Khi đối soát, Server kiểm tra lại quyền hiện tại.
- Phiên có hạn 8 giờ. Khi chưa đăng nhập, API của IPC chỉ trả mã và loại thiết bị. `EDGE_API_HOST` giữ `127.0.0.1`; muốn mở ra mạng LAN thì cần thêm giới hạn số lần nhập sai mật khẩu.
- Giới hạn chấp nhận: chữ ký không có thời hạn riêng, nên IPC đang mất kết nối không biết tài khoản vừa bị thu hồi quyền.

## 7. Thông số chính

| Thông số | Giá trị | Nơi khai báo |
|---|---|---|
| MQTT | QoS 1, TLS cổng 8883, heartbeat khoảng 10 giây | `ipc_core/runtime.py` |
| Hạn trực tuyến | IPC 35 giây, Server 45 giây | `Server/inventory/mqtt.py`, `services.py` |
| Hạn lệnh Server | 30 giây, thêm 30 giây rồi ghi thất bại nếu chưa gửi, hoặc chưa xác định nếu đã gửi | `services.py` |
| Gửi Outbox của Server | Theo loạt tối đa 100 bản tin, chờ PUBACK chung 3 giây; gửi lại sau 5 giây | `mqtt.py` |
| Serial ESP32 | 115200, PING 1 giây, mất liên kết sau 5 giây, chờ kết quả 70 giây | `serial_manager.py` |
| Master và Slave | Heartbeat 0,5 giây, mất liên kết sau 2,5 giây | `ESP32/common/firmware_protocol.h` |
| Chuyển động | Slave 7 giây; cả trình tự 24 giây (3 giá), 55,5 giây (6 giá) | `firmware_protocol.h`, `master_config.h` |
| Ngưỡng tại firmware | MQ-2 ADC ≥ 2000; bật ≥ 35 °C, ≥ 80% RH; tắt ≤ 33 °C, ≤ 75% RH | `firmware_protocol.h`, `master_config.h` |
| Ngưỡng tại Server | Mặc định như firmware; mức bật sửa được trong `SystemSetting`, mức tắt thấp hơn 2 °C, 5% RH | `monitoring.py` |
| Cảnh báo lỗi lặp lại | 3 lần trong 30 phút | `ipc_core/app/core/config.py` |
| Simulation | Bước giá 100 mm; 25 mm/s | `Simulation/gap_controller.py` |

ADC của MQ-2 là giá trị thô, không đổi sang ppm.
