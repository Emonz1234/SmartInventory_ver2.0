# Giao thức Serial và TCP

## IPC ↔ Master

USB Serial Master 115200, cấu hình Arduino mặc định 8N1; pySerial khởi tạo với baud từ Settings và mặc định các tham số frame còn lại. Edge Settings mặc định 9600 dùng chung. Phải kiểm cấu hình IPC đang dùng khớp 115200. Dòng UTF-8/ASCII, newline, Master parse space/tab/CR bằng strtok; SerialManager gom prefix qua read timeout, read_until 4096 và ngưỡng 8192 byte. Firmware giới hạn buffer theo khai báo, xử lý overflow ở newline. Không có CRC/checksum ở giao thức ứng dụng.

| Hướng | Frame hoặc template lấy từ mã | Ý nghĩa |
|---|---|---|
| IPC → Master | `PING`, `OPEN 2`, `CLOSE 2`, `STOP 2`, `STATUS 2`, `RESET 2` | Lệnh 1–3 tại Master; adapter chấp nhận đến 65535 |
| Master → IPC | `PONG`, `ACK OPEN 2` | Heartbeat, ACK lệnh theo action/rack |
| Master → IPC | `STATE 2 OPENED`, `STATUS 1 CLOSED 0 1 1900` | STATE enum, STATUS local thêm open limit, close limit và ADC |
| Master → IPC | `ERROR 1 PERSON_DETECTED`, `ERROR 0 INVALID_COMMAND` | Lỗi rack hoặc frame chung; lỗi chuỗi trả thêm SEQUENCE_FAILED |
| Master → IPC | telemetry JSON | `type,rack_id,temperature,humidity,gas,gas_alert,infrared_detected,dht_valid`; gas raw 12 bit, bool báo alarm/IR/valid |

Ví dụ theo nhánh DHT lỗi của `updateSensorsAndTelemetry`, ADC minh họa: `{"type":"telemetry","rack_id":1,"temperature":0.0,"humidity":0.0,"gas":1900,"gas_alert":false,"infrared_detected":false,"dht_valid":false}`. `HardwareAdapter` giữ gas, ánh xạ gas_alert sang smoke, nhận tập state hợp lệ, so limit với STATUS endpoint, từ chối kiểu/biên lỗi. Master STATUS remote trả STATE qua relay thay vì frame STATUS mở rộng. Dòng startup/diagnostic và `SEQUENCE_FAILED target=...` không thuộc tập text được nhận có cấu trúc, kể cả khi đi cùng ERROR chuẩn. ACK/state IPC thiếu ID trên dây, nên manager ghép theo action/address và pending; STATUS local không được dùng để hoàn thành pending. Timeout IPC có thể phát STOP và bỏ pending. [SerialManager](../ipc_core/app/serial/serial_manager.py#L142), [adapter](../ipc_core/adapters.py#L25), [firmware](../ESP32/master_serial_01/src/main.cpp#L472).

## Master ↔ Slave

SoftAP Master, Slave STA kết nối TCP `192.168.4.1:3333`. Credential không chép vào báo cáo. Hai slot, HELLO nhận rack 2/3, gửi STATUS sau đăng ký; ID là bộ đếm Master trong RAM. Frame là dòng, không checksum, không bọc binary.

| Hướng | Cú pháp | Xử lý |
|---|---|---|
| Slave → Master | `HELLO 2` | Gán session slot theo rack |
| Master → Slave | `CMD 17 2 OPEN` | ID chuỗi token; rack đích; OPEN/CLOSE/STOP/RESET/STATUS/PING |
| Slave → Master | `ACK 17 2 OPEN` | Lệnh được nhận. Slave lưu last reply và phát lại cho cùng ID gần nhất |
| Slave → Master | `STATE 17 2 OPENING`, `STATE 17 2 OPENED` | Tiến trình/endpoint, so ID ở Master trước khi chuyển bước |
| Slave → Master | `ERROR 17 2 OPEN_TIMEOUT`, `PONG 2` | Lỗi hoặc heartbeat reply |

Receiver giữ buffer qua vòng lặp, đọc từng byte, tách mọi newline nên xử lý được nửa bản tin và nhiều dòng trong cùng batch TCP. Kích thước 160 byte ở mỗi đầu; overflow discard tới newline, kiểm cú pháp/ID/slot trước dispatch. Nhánh điều kiện CR cần kiểm thử riêng vì CR rơi vào nhánh overflow của hai parser TCP. Slave không thấy reset buffer RX ngay khi reconnect; prefix phiên trước có thể dính đầu phiên sau. PING 1500 ms, timeout heartbeat Slave 6000 ms khi chạy, reconnect 3000 ms, connect timeout 500 ms. Master giám sát socket và step timeout, không thấy cửa sổ resend CMD theo ID hoặc timeout PONG độc lập. [MasterNet](../ESP32/master_serial_01/src/master_network.h#L105), [Slave](../ESP32/common/slave_firmware.h#L146).

## IPCSIM ↔ Simulation

`SimulationAdapter.encode` phát `0|<address>|<action>` với 0 LIGHT, 1 OPEN, 2 CLOSE, 3 VENTILATE, 4 HOME, 5 LIGHT_OFF. `RecoveryService` gửi thêm điều khiển JSON theo nhóm để query/recover/stop và theo dõi snapshot có request/fault context. `MasterCom` tạo JSON telemetry/operation/breakdown, có `SIMSTT|` với dữ liệu base64/zlib cho snapshot; edge giới hạn giải nén 65536 byte. Adapter chọn theo DEVICE_TYPE. [Adapter](../ipc_core/adapters.py#L6), [MasterCom.control](../Simulation/virtual_serial/virtual_master_controller.py#L313), [RecoveryService.send](../ipc_core/recovery_service.py#L52).
