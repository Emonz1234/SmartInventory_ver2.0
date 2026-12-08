# Kiến trúc firmware

Ba project PlatformIO `esp32dev`, platform `espressif32`, framework Arduino. Master dùng ESP32Servo, DHT sensor library và Adafruit Unified Sensor; Slave dùng ESP32Servo/WiFi, tập trung logic tại `ESP32/common/slave_firmware.h`, build xác định `LOCAL_RACK`. Version thư viện/platform không được ghim trong các ini. [Master ini](../ESP32/master_serial_01/platformio.ini), [Slave ini](../ESP32/slave_wifi_02/platformio.ini).

| Node | Khởi tạo | Vòng lặp |
|---|---|---|
| Master 1 | Serial 115200, SoftAP/TCP, log nguyên nhân reset, GPIO, ADC 12-bit, servo và DHT11. Đọc limit để suy vị trí ban đầu rồi kiểm liên động và phát STATE/READY | Network loop → safety → motion → Serial → safety → motion → telemetry DHT → timeout chuỗi |
| Slave 2 / 3 | Limit với pullup, suy vị trí, Wi-Fi STA auto reconnect | Motion và heartbeat khi đang chạy → TCP reconnect hoặc đọc/gộp dòng → delay(1); handshake HELLO sau connect |

Không thấy ứng dụng tạo FreeRTOS task, queue, mutex, semaphore hoặc pin core trong các entrypoint ESP32 được khảo sát. Đơn vị lập lịch của ứng dụng là vòng lặp Arduino, millis và trạng thái. Wi-Fi/Arduino có thể dùng task nội bộ, ngoài mã ứng dụng. Sơ đồ vòng lặp tại [firmware-loop.mmd](DIAGRAMS/firmware-loop.mmd). Lệnh đến không chạy vòng chờ hết hành trình; giám sát diễn ra sau khi hàm I/O trả quyền. Slave connect có timeout 500 ms; đọc DHT, Serial/TCP ghi và vòng drain TCP có thể kéo dài vòng lặp. Serial RX Master có ngân sách 64 byte mỗi lượt. Chưa có đo worst-case loop latency.

`MasterNet` có 2 client slot; `HELLO 2/3` gán rack, ngăn hai slot cùng một ID, yêu cầu STATUS lúc đăng ký, gửi PING theo chu kỳ. Slave phản hồi bằng ID của CMD, lưu một reply gần nhất để xử lý lặp tức thời. Sequence chỉ khớp endpoint rack/ID, event lỗi có xử lý riêng. Master forward frame theo rack; IPC không nhận ID TCP. [Master setup/loop](../ESP32/master_serial_01/src/main.cpp#L671), [MasterNet](../ESP32/master_serial_01/src/master_network.h), [Slave](../ESP32/common/slave_firmware.h#L134).

Bản thiết kế [sáu giá](../docs/firmware-design/ESP32_6_RACK_FIRMWARE_DESIGN.md) mô tả rack 1 cố định và cấu trúc mục tiêu. Main hiện tại gắn servo và limit cho rack 1, rack 4–6 chưa định tuyến. Thiếu schema điện/as-built, xác nhận phiên bản flash và log đo phần cứng để gắn code với hệ lắp đặt. Sơ đồ luồng nguyên mẫu tách khỏi sơ đồ mục tiêu.
