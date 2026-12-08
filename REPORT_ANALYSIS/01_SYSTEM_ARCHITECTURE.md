# Kiến trúc tổng thể

Server sở hữu dữ liệu cấu hình và sổ tồn chính thức. IPC giữ projection SQLite, điều phối thao tác cục bộ và chuyển đổi giao thức. Master điều phối các bước của nguyên mẫu ESP32, Slave chấp hành từng lệnh. Trong tuyến mô phỏng, `MasterCom` và `GapMovementController` đảm nhận phần tương đương kết nối và cơ khí. [Sơ đồ tổng thể](DIAGRAMS/system.mmd)

| Tuyến | Phương tiện và vai trò |
|---|---|
| Web Server → Django | HTTP qua Nginx trong compose. Session/CSRF và API quản trị/nghiệp vụ |
| Web IPC → FastAPI cục bộ | HTTP, API cấp phiên operator và dữ liệu theo quyền. UI dùng chung hai loại edge |
| IPC → Django | HTTP(S) `SERVER_URL` cho đăng nhập/kiểm tra vai trò trực tuyến |
| MQTT Worker ↔ edge | Mosquitto/TCP, cấu hình TLS; sync, command, ack, events, telemetry, status |
| IPC ↔ Master | USB Serial dạng dòng tại 115200 theo firmware |
| IPCSIM ↔ Simulation | Cổng Serial vật lý/ảo theo cấu hình, mặc định Simulation 9600 |
| Master ↔ Slave | ESP32 SoftAP, TCP/3333, Master server và hai Slave client |

## Định danh và phạm vi dữ liệu

`Device.device_id` là khóa nghiệp vụ/căn cước MQTT. `Device.device_type` và `Cabinet.domain` dùng IPC/IPCSIM, UI/permissions và lịch sử dùng REAL/SIMULATION. Cabinet thuộc tối đa một Device tại thời điểm gán, duy nhất `(device,cabinet_index)`. Rack có PK, chỉ số hiển thị nội bộ `rack_index` 1–6, `code`, và địa chỉ tuyến `address`. Shelf và Bin là các cấp kho phần mềm, không phải nút firmware. `services.assign` đối chiếu domain và địa chỉ trùng trong Device. IPC được gán cabinet_index 1; IPCSIM được gán 1–22. Địa chỉ Simulation nhóm `g`, giá `r`: `(g-1)*6+r`; nhóm 2 giá 3 có địa chỉ 9. Phần cứng thực tế theo parser Master chỉ nhận 1–3. [Model](../Server/inventory/models.py#L8), [gán phạm vi](../Server/inventory/services.py#L104), [topology](../Simulation/topology.py).

## Luồng và mất kết nối

Lệnh từ Server đi từ Operation/Outbox qua broker tới Runtime, qua kiểm tra revision/quyền phát và Serial tới bộ chấp hành. ACK, tiến trình, endpoint và lỗi trở lại qua Serial, sau đó MQTT cập nhật Operation và trạng thái. Phê duyệt có thể xảy ra tại IPC trước phát Serial và xác nhận hàng hóa là một bước nghiệp vụ riêng. Telemetry đi qua parsing, lưu snapshot/chiếu trạng thái và sinh Alarm theo code Server. Khi mất MQTT, lệnh từ xa và cập nhật master gián đoạn; thao tác cục bộ có thể tiếp tục theo dữ liệu và quyền đã đồng bộ, sau đó đối soát. Khi mất Serial, edge báo trạng thái mất kết nối/không chắc chắn; Slave tự xử lý mất TCP/heartbeat theo firmware. Xem [MQTT](04_MQTT_AND_SYNCHRONIZATION.md), [an toàn](08_HARDWARE_AND_SAFETY.md).

## Khả năng mở rộng

Server định danh và đồng bộ theo Device; broker dùng namespace và ACL, IPCSIM có thể dùng nhiều instance và cổng theo nhóm. Firmware Master dùng hai slot TCP cố định; tăng số IPC quản lý độc lập khác với tăng Slave trong một Master. Simulation 22 × 6 = 132 địa chỉ cấu hình, cao hơn một nhóm so với mục tiêu đồ án; các kết nối và cách chia nhóm phải dựa vào cấu hình triển khai. Chưa có bằng chứng đo đồng thời 126 giá hay giới hạn hiệu năng đa IPC. [Cấu hình edge](../ipc_core/app/core/config.py#L33), [slot mạng](../ESP32/master_serial_01/src/master_network.h#L22).
