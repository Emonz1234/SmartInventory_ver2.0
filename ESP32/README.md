# Firmware Smart Inventory ESP32

Rack 1 cố định dùng ESP32 Master, kết nối IPC qua USB Serial. Master mở Wi-Fi AP và TCP server cho mỗi ESP32 Slave điều khiển một Rack di động.

| Cấu hình | Master | Slave bắt buộc | Đèn lối đi |
|---|---|---|---:|
| Kiểm thử, 3 Rack | `master_test` | `slave_2`, `slave_3` | 2 |
| Hoàn chỉnh, 6 Rack | `master` | `slave_2` đến `slave_6` | 5 |

Cả hai build mặc định chạy `MONITOR`. STATUS, STOP và RESET hoạt động qua V2. Kiểm thử OPEN/CLOSE trên board ở chế độ này xác nhận lệnh bị từ chối.

## 1. Đấu nối

Các GPIO dưới đây lấy từ firmware, theo sơ đồ đấu nối của bản 3 giá trên board ESP32 DevKit V1 30 chân. Ô **Chưa gán** có giá trị `-1` và cần đối chiếu sơ đồ thực tế trước khi cấu hình.

| Master, Rack 1 | GPIO | Tín hiệu |
|---|---:|---|
| USB tới IPC | USB | 115200 baud, 8N1 |
| DHT11 DATA | 18 | Nhiệt độ/độ ẩm |
| MQ-2 AO | 34 | ADC1, 12 bit, qua mạch chia áp 2/3 |
| LED lỗi | 26 | Output, tác động HIGH |
| Buzzer | 25 | Output qua transistor NPN, tác động HIGH |
| E-Stop, tiếp điểm NO (23-24) | 27 | Nối GPIO với GND. Input pull-up, LOW khi đang nhấn |
| LED chuyển động | 32 | Output, tác động HIGH |
| LED lối đi 1 (Rack 1-2), lối đi 2 (Rack 2-3) | 19, 21 | Output HIGH. Phần tử đầu của `AislePins` là lối giữa Rack 1 và 2. Lối 3–5 của bản 6 Rack chưa gán |
| Không lắp cảm biến | 23 | Chân `Ir` để trống, input pull-up nên luôn đọc là không có người |

| Mỗi Slave, Rack 2–6 | GPIO | Tín hiệu |
|---|---:|---|
| Servo SG90 quay liên tục (360°) | 13 | PWM 50 Hz. 1500 µs là điểm đứng yên; OPEN 1600 µs, CLOSE 1400 µs. Độ rộng xung chỉ quyết định chiều và tốc độ, công tắc hành trình quyết định điểm dừng |
| Công tắc mở, đóng | 32, 33 | Input pull-up, tác động LOW |
| IR OUT | 27 | Input pull-up, LOW là có người. Slave k canh lối giữa Rack k-1 và k |

Công tắc hành trình đấu COM với GND, NO với GPIO. E-Stop LA38 dùng hai tiếp điểm: NC (11-12) cắt nguồn +5 V của servo bằng phần cứng, NO (23-24) báo cho Master. Đứt dây NO thì Master không biết nút đã nhấn, nên kiểm tra cả hai tiếp điểm trước mỗi buổi thử. E-Stop chưa được thử trên mạch thật.

Cách ly nguồn chuyển động trước khi kiểm tra dây. Đối chiếu mức tín hiệu 3,3 V và dải ADC của MQ-2. Kiểm tra nguồn riêng của servo và GND tham chiếu chung với ESP32. Trước khi mở khóa chuyển động, xác minh chiều servo, hành trình, cực tính công tắc, vùng IR, lực giữ sau ngắt PWM, quãng dừng và mạch ngắt nguồn độc lập. Các giá trị PWM và timeout là thông số firmware.

Hiệu chỉnh servo: sửa `ServoNeutral` nếu xung 1500 µs vẫn làm servo quay, sửa `ServoSpeed` để đi hết hành trình trong khoảng 3 giây. Servo quay ngược chiều thì đổi dấu `ServoSpeed`.

Khi bảo vệ tác động lúc đang chuyển động, Slave ghi ra USB (115200 baud) một dòng `TRIP <mã lỗi> signal_us=... stop_us=... delta_us=...`. `delta_us` là thời gian từ lúc có tín hiệu đến lúc ngừng cấp xung servo; với lỗi mất liên lạc, mốc đầu là lần nhận PING cuối cùng.

Slave còn ghi mỗi 100 ms một dòng `ALIVE <rack> ms=<thời gian từ khi khởi động> <vị trí> <chuyển động> <lỗi>`, kể cả khi mất kết nối với Master. Khi thử ngắt nguồn, dòng `ALIVE` cuối cùng là mốc ngắt, sai số khoảng một chu kỳ. Khi chưa nối được Master, mỗi lần thử kết nối có thể làm dòng log chậm thêm tối đa 500 ms. Mở cổng của Slave và Master trên cùng máy tính bằng `pio device monitor -b 115200 --filter time` để hai log có chung đồng hồ; cổng Master chỉ mở được khi IPC không dùng nó.

## 2. Cấu hình firmware

| Hạng mục | File và tham số | Mặc định |
|---|---|---|
| Số Rack và Slave | [master/platformio.ini](master/platformio.ini), `RACK_COUNT` | 3 hoặc 6. Số Slave = số Rack trừ 1 |
| Địa chỉ Slave | [slave/platformio.ini](slave/platformio.ini), `LOCAL_RACK` | Chọn env theo Rack 2–6 |
| Wi-Fi và TCP | [common/firmware_protocol.h](common/firmware_protocol.h), `WIFI_SSID`, `WIFI_PASSWORD`, `MasterIp`, `Port` | `SmartInventory`, `12345678`, `192.168.4.1:3333`. Giữ đồng nhất các board trong Cabinet |
| GPIO hiện có | `common/firmware_protocol.h`, `Dht`, `Gas`, `Ir`, `Led`, `Buzzer`, `ServoPin`, `OpenLimit`, `CloseLimit`, `SLAVE_IR_PIN` | Theo hai bảng trên. `SLAVE_IR_PIN` đặt trong `build_flags` chung của [slave/platformio.ini](slave/platformio.ini) |
| Servo và phát hiện hành trình | `common/firmware_protocol.h`, `ServoHz`, `ServoMin`, `SlaveServoMax`, `ServoNeutral`, `ServoSpeed`, `Debounce`, `SlaveMotionTimeout` | 25 ms xác nhận công tắc, 7.000 ms timeout Slave |
| Ngưỡng và chu kỳ mẫu | `common/firmware_protocol.h`, `GasThreshold`, `GasPeriod`, `DhtPeriod`, `AlivePeriod`. [master_config.h](master/src/master_config.h), `DhtTemperatureWarning`, `DhtTemperatureClear`, `DhtHumidityWarning`, `DhtHumidityClear` | MQ-2 ADC 2.000, 100 ms. DHT11 bật cảnh báo ở 35 °C hoặc 80% RH, tắt ở 33 °C và 75% RH, 2.000 ms. Log `ALIVE` của Slave 100 ms |
| Ngoại vi bổ sung và khóa chuyển động | `master/src/master_config.h`, `AislePins`, `EstopPin`, `MotionLedPin`, `AutomaticMovementEnabled` | GPIO theo bảng Master, khóa chuyển động bật |
| Giám sát và trình tự | `common/firmware_protocol.h`, `Heartbeat`, `LinkTimeout`, `IpcLinkTimeout`, `AckTimeout`, `StepTimeout`, `ReconnectPeriod`, `ConnectTimeout` | Lần lượt 500, 2.500, 5.000, 1.800, 10.500, 3.000 và 500 ms |
| Cảnh báo và tổng timeout | `master/src/master_config.h`, `MotionLedPeriod`, `FaultLedPeriod`, `PreMotionWarning`, `PreMotionBuzzer`, `SequenceTimeout` | Chu kỳ LED 1.000/500 ms, cảnh báo trước 1.000 ms, buzzer 500 ms. Tổng timeout 24.000/55.500 ms cho 3/6 Rack |

## 3. Build và nạp

Cài PlatformIO và chạy PowerShell ở thư mục gốc repository. Dùng `pio device list` để xác định COM. Các lệnh bên dưới hỏi cổng của từng board, nên có thể cắm lần lượt theo lời nhắc. Giữ nguồn chuyển động cách ly.

### Ba ESP32

```powershell
pio run -d ESP32/master -e master_test
pio run -d ESP32/slave -e slave_2 -e slave_3
pio run -d ESP32/master -e master_test -t upload --upload-port (Read-Host 'COM Rack 1')
pio run -d ESP32/slave -e slave_2 -t upload --upload-port (Read-Host 'COM Rack 2')
pio run -d ESP32/slave -e slave_3 -t upload --upload-port (Read-Host 'COM Rack 3')
```

### Mở rộng lên sáu ESP32

Giữ nguyên firmware V2 của Slave 2 và 3 đã nạp theo quy trình trên. Nạp Slave 4–6 và nạp lại Master với env `master`.

```powershell
pio run -d ESP32/master -e master
pio run -d ESP32/slave -e slave_4 -e slave_5 -e slave_6
pio run -d ESP32/slave -e slave_4 -t upload --upload-port (Read-Host 'COM Rack 4')
pio run -d ESP32/slave -e slave_5 -t upload --upload-port (Read-Host 'COM Rack 5')
pio run -d ESP32/slave -e slave_6 -t upload --upload-port (Read-Host 'COM Rack 6')
pio run -d ESP32/master -e master -t upload --upload-port (Read-Host 'COM Rack 1')
```

## 4. Kiểm tra và vận hành

1. Sau khi kiểm tra đấu nối và nạp, khởi động Master rồi Slave. Để thử Serial trực tiếp, chạy `pio device monitor -d ESP32/master -b 115200 --port (Read-Host 'COM Master')`.
2. Gửi `HELLO bench-01` rồi `PING`. Kiểm tra `PONG` và `CAP V2 3 MONITOR <boot-id> RECOVERY_REQUIRED` khi khởi động bản ba Rack. Bản sáu Rack báo `6`. Duy trì PING mỗi giây trong phiên kiểm thử.
3. Gửi STATUS cho từng Slave. Kiểm tra CLOSED/OPENED ở đầu hành trình, UNKNOWN khi cả hai công tắc nhả và lỗi khi cả hai tác động. Kiểm tra telemetry DHT11, MQ-2 và IR của từng Slave. Slave không gán chân IR hoặc STATE V2 cũ ba trường được xem là UNKNOWN.
4. Đóng Serial Monitor trước khi mở IPC. Trong [IPC/.env.example](../IPC/.env.example) xem các biến mẫu, rồi đặt `DEVICE_TYPE=IPC`, `HARDWARE_ENABLED=true`, `SERIAL_ENABLED=true`, `SERIAL_BAUDRATE=115200`, `SERIAL_PORT` theo COM Master, `SERIAL_GROUP_PORTS={}` và `HARDWARE_RACK_COUNT=3` hoặc `6` trong `IPC/.env`. Dùng Cabinet thử phù hợp và DB riêng nếu thử với bản sao. IPC gửi HELLO/PING và đối chiếu CAP trước OPEN/CLOSE/RESET. Timeout kết quả IPC tối thiểu 70 s.
5. RESET tại địa chỉ 1 khi liên động đã hết, đủ Slave có STATE mới, cơ cấu đứng yên và vector có mọi CLOSED đứng trước mọi OPENED. RESET xác nhận vị trí có sẵn. Sau STOP hoặc mất kết nối, kiểm tra lại điều kiện và dùng ID mới cho lần RESET tiếp theo.
6. Kiểm tra STATUS, RESET, OPEN, CLOSE và STOP bằng các dòng dưới đây. Khi cần mở thử lối giữa Rack 3 và 4 trên bản sáu Rack, dùng `CMD open-04 4 OPEN`. Trong MONITOR, OPEN/CLOSE trả `UNSUPPORTED_ACTION`. STOP và STATUS vẫn dùng được khi phiên IPC hết hạn.

```text
CMD status-02 2 STATUS
CMD status-03 3 STATUS
CMD reset-01 1 RESET
CMD open-01 1 OPEN
CMD close-01 1 CLOSE
CMD stop-01 1 STOP
```

## 5. Xử lý sự cố

| Hiện tượng | Nguyên nhân có thể | Cách xử lý |
|---|---|---|
| Không có COM hoặc cổng báo bận | Cáp chỉ cấp nguồn, driver USB Serial hoặc IPC/Monitor đang giữ cổng | Đổi cáp dữ liệu, chạy `pio device list` và chỉ giữ một tiến trình trên COM |
| Không nhận PONG/CAP | COM hoặc baud sai, thiếu LF, firmware chưa đúng | Chọn COM Master, 115200 8N1, kiểm tra env và gửi lại PING |
| `SLAVE_OFFLINE` hoặc đăng ký bị từ chối | Slave thiếu nguồn, sai AP/địa chỉ, địa chỉ trùng hoặc STATE hết hạn | So env và dải Rack trong CAP, kiểm tra nguồn/AP và STATUS từng Slave |
| IPC báo lệch Cabinet | `HARDWARE_RACK_COUNT` khác CAP | Chọn đúng env Master và cấu hình Cabinet tương ứng |
| UNKNOWN hoặc `LIMIT_CONFLICT` | Cơ cấu giữa hành trình, dây/cực tính bị sai hoặc cả hai limit tác động | Cách ly nguồn chuyển động, kiểm tra công tắc và vị trí thực, xác lập endpoint hợp lệ trước RESET |
| RESET bị từ chối | Phiên hết hạn, liên động đang tác động, đang dừng hoặc vector lỗi | Kiểm tra PING, IR, MQ-2, E-Stop và STATUS toàn nhóm. Gửi lại bằng ID mới khi đã đủ điều kiện |
| OPEN/CLOSE trả `UNSUPPORTED_ACTION` | Build đang ở MONITOR | Dùng kết quả để xác nhận khóa. Chỉ xem xét đổi profile sau khi phần cứng và dừng khẩn cấp đã được xác minh |
| Timeout hoặc RESULT không rõ | Mất liên lạc, phản hồi quá hạn hoặc chưa xác nhận endpoint | Kiểm tra cổng, mạng, STATE và log theo ID. Đối chiếu yêu cầu IPC đang chờ trước khi phát lệnh mới |

## 6. Tham chiếu giao thức V2

Cả Serial và TCP dùng dòng ASCII phân biệt hoa thường, LF hoặc CRLF, tối đa 159 byte trước LF. ID dài 1–64 ký tự thuộc `[A-Za-z0-9_-]`. Dấu `-` đứng riêng biểu thị STATE/ERROR tự phát. Serial dùng phiên của cổng USB và TCP mang session trên từng khung sau đăng ký.

```text
# IPC ↔ Master
HELLO <ipc_session>
PING
PONG
CAP V2 <rack_count> <profile> <boot_id> <READY|RECOVERY_REQUIRED>
CMD <id> <rack> <OPEN|CLOSE|STOP|RESET|STATUS>
ACK <id> <rack> <action>
STATE <id|-> <rack> <state>
RESULT <id> <rack> <SUCCESS|FAILED|REJECTED|ABORTED>
ERROR <id|-> <rack> <error>

# Master ↔ Slave
HELLO <rack> V2
HELLO_ACK <session> <registration_id> <rack> V2
CMD <session> <step_id> <rack> <action>
PONG <session> <probe_id> <rack> V2
ACK <session> <step_id> <rack> <action>
STATE <session> <step_id|-> <rack> <position>,<motion>,<fault|->,<IR>
RESULT <session> <step_id> <rack> <result>
ERROR <session> <step_id|-> <rack> <error>
```

- ACK báo nhận, RESULT kết thúc yêu cầu. Lệnh bị từ chối trả ERROR và RESULT REJECTED. IPC dùng ID và địa chỉ để ghép phản hồi, kiểm tra ACK trước khi ghi nhận SUCCESS và loại yêu cầu chờ cũ khi boot ID đổi. Master lưu 16 lệnh điều khiển và 8 STATUS, Slave lưu 12 lệnh mỗi phiên TCP. ID trùng với nội dung khác trả `DUPLICATE_ID_CONFLICT`.
- TCP từ chối địa chỉ trùng hoặc ngoài cấu hình bằng `ERROR DUPLICATE_OR_INVALID_ADDRESS`. Master gửi CMD PING và CMD STATUS cùng probe ID. Chỉ STATE đúng probe làm mới thời hạn liên lạc của Slave. Slave tự gửi STATE với ID `-` ngay khi IR đổi (cách nhau ít nhất 25 ms); Master cập nhật trạng thái và dừng lệnh đang chạy nếu có người, không chờ probe kế tiếp. Position có UNKNOWN/CLOSED/OPENED/INVALID. Motion có IDLE/OPENING/CLOSING/STOPPED/FAULT. IR có UNKNOWN/CLEAR/DETECTED. STATE Serial gộp lỗi thành ERROR.
- OPEN 1 và 2 chọn cùng lối. OPEN k chọn lối ngay trước Rack k. CLOSE đưa các Rack di động về CLOSED. Planner mở theo địa chỉ giảm, đóng theo địa chỉ tăng. Master tiến bước sau ACK, STATE đúng đích ở IDLE và RESULT SUCCESS đúng ID.
- Telemetry JSON có `type=telemetry`, `rack_id`, `temperature`, `humidity`, `gas`, `gas_alert`, `infrared_detected`, `dht_valid` và `dht_warning`. DHT lỗi gửi `null` cho nhiệt độ/độ ẩm. `gas` là ADC thô 0–4095. IPC dùng `gas_alert` làm cờ `smoke` tương thích. Bản tin này chỉ dành cho Rack 1.
- IR của từng Slave có bản tin riêng `{"type":"telemetry","rack_id":2,"infrared_detected":false}`. Master gửi khi giá trị đổi, kể cả trong lúc chạy trình tự, và gửi lại toàn bộ sau mỗi HELLO của IPC; không gửi khi IR là UNKNOWN hoặc Slave mất kết nối. IPC chỉ đặt và xóa cờ có người theo telemetry, vì `ERROR ... PERSON_DETECTED` mang địa chỉ Rack được ra lệnh, không phải Rack có người.

Đối chiếu các khung với [parser firmware](common/firmware_protocol.h), [Master TCP](master/src/master_network.h), [Slave](common/slave_firmware.h) và [HardwareAdapter](../ipc_core/adapters.py). [Kiểm thử host](tests/test_firmware.cpp) hỗ trợ C++17 với `tests/stubs` và `RACK_COUNT=3` hoặc `6`.
