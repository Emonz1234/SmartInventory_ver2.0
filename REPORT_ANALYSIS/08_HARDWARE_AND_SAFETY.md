# Phần cứng và liên động

| Node | GPIO | Tín hiệu và cấu hình mã |
|---|---:|---|
| Master | 13 | Servo PWM 50 Hz, attach 500–2500 µs, OPEN 1300, STOP 1500, CLOSE 1700 µs |
| Master/Slave | 32 / 33 | Open/close limit, INPUT_PULLUP, active LOW |
| Master | 26 / 25 | LED đỏ / buzzer OUTPUT, HIGH khi latch lỗi |
| Master | 34 | MQ-2 INPUT analog, ADC 12-bit; 100 ms, ngưỡng >= 2000 raw |
| Master | 18 | DHT11, nhiệt độ/độ ẩm và mẫu telemetry mỗi 2000 ms |
| Master | 23 | IR INPUT_PULLUP, active LOW; kiểm theo vòng lặp và trước lệnh chuyển động |
| Slave | 13 | Servo điều khiển giá trị góc 100/10; stop bằng detach theo code |

[Master khai báo](../ESP32/master_serial_01/src/main.cpp#L20), [Slave khai báo](../ESP32/common/slave_firmware.h#L20). Giá trị góc/pulse là lệnh điện phần mềm. Chưa có dữ liệu hiệu chuẩn hành trình, tải, quãng dừng hoặc sơ đồ dây hoàn công.

| Tình huống | Phản ứng hiện tại |
|---|---|
| IR active, MQ-2 đạt ngưỡng, cả hai limit active | Master ưu tiên LIMIT_CONFLICT → SMOKE_ALARM → PERSON_DETECTED. Stop PWM, ERROR latching, LED/buzzer, abort sequence; STOP remote chỉ được gửi theo nhánh bước thuộc sequence. |
| Không đến limit | Master 5 s, Slave 7 s → OPEN_TIMEOUT/CLOSE_TIMEOUT. Timeout bước Master 9 s, IPC command timeout riêng. |
| DHT NaN | Xuất nhiệt/ẩm 0 và dht_valid=false; không thấy DHT NaN khóa servo. Cần kiểm end-to-end cách quality flag đi vào cảnh báo. |
| Mất TCP Master–Slave | Master phát lỗi đường truyền khi phát hiện mất slot; Slave đang chạy latch COMMUNICATION_LOST khi quá heartbeat. Không suy ra dừng tức thời khi socket mất. |
| Mất IPC–Master | IPC ngắt liên kết, giữ intent không chắc chắn và polling lại khi reconnect. Master vẫn chạy logic riêng; firmware không có dead-man theo IPC heartbeat trong loop đã đọc. |
| Khởi động lại giữa hành trình | Limit suy endpoint, UNKNOWN nếu cả hai nhả. Không có homing vật lý bắt buộc trước mọi lệnh mới trong firmware hiện tại. |
| RESET | Master kiểm nguy cơ tươi, hạ LED/buzzer và tính lại state nếu hợp lệ; Slave xử lý tại limit/physical state; cần xác nhận liên động và endpoint toàn hệ trước tiếp tục. |

Công tắc và IR được đọc trực tiếp, chưa thấy debounce phần mềm riêng. Slave tự kiểm limit và heartbeat, không có pin IR/MQ-2 riêng trong header. Cảnh báo UI hoặc acknowledgment bảo trì là giám sát, khác với tác động dừng servo. MQ-2 là cảnh báo môi trường đồng thời được dùng làm liên động tại Master. Chưa có bằng chứng về E-stop độc lập, safety relay, đặc tính fail-safe, độ bao phủ vùng phát hiện, dừng theo tải hay chứng nhận an toàn máy. [Master safety](../ESP32/master_serial_01/src/main.cpp#L361), [Slave motion](../ESP32/common/slave_firmware.h#L106), [sơ đồ](DIAGRAMS/safety.mmd).
