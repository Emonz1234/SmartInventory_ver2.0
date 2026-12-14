# Báo cáo kiểm thử firmware

> Kết quả lịch sử theo các environment tại thời điểm kiểm thử. Lệnh build hiện hành nằm trong [README ESP32](../../ESP32/README.md#3-build-và-nạp).

## PlatformIO

```powershell
pio run -j 4 -d ESP32/master_serial_01 -e master -e master_fixed_test -e master_fixed_six
pio run -j 4 -d ESP32/slave_wifi_02 -e slave2 -e slave3 -e slave4 -e slave5 -e slave6
pio run -j 4 -d ESP32/slave_wifi_03 -e slave2 -e slave3 -e slave4 -e slave5 -e slave6
```

Cả 13 môi trường build thành công: ba môi trường Master và năm môi trường ở mỗi project Slave.

Build dùng board `esp32dev`, Arduino ESP32 của PlatformIO và ESP32Servo 3.2.1. Phần build chỉ tạo binary.

## Kiểm thử host firmware

```powershell
zig c++ -std=c++17 -target x86_64-windows-gnu -Wall -Wextra -Werror -I ESP32/tests/stubs ESP32/tests/test_firmware.cpp -o firmware-host.exe
.\firmware-host.exe
```

Đã chạy cùng bài kiểm thử cho ba profile, dùng cờ mặc định, `-DFIXED_MASTER=1`, và `-DFIXED_MASTER=1 -DCABINET_RACKS=6`. Cả ba trả `Firmware host checks passed`. Stub GPIO, servo, socket và clock cho phép chạy mã xử lý thực của Master/Slave trên host. Các nhóm đã kiểm thử:

- LF/CRLF, dòng bị phân mảnh hoặc gộp, overflow và bỏ prefix khi reset. Đăng ký trùng, bản tin sai phiên, Rack hoặc step ID.
- Planner ba Rack và mảng sáu Rack, bỏ bước dư, chuyển lối đi, endpoint chưa biết, bố trí không hợp lệ và millis rollover.
- Master từ chối lệnh xung đột hoặc thiếu Slave, nhận STATUS/PING khi đang chạy, hủy khi Slave mất kết nối, chờ cả chuỗi và giữ kết quả lỗi khi bước cuối thất bại.
- Khởi động từ UNKNOWN/CLOSED/OPENED, ngắt điều khiển khi chạm endpoint, debounce, hai limit cùng tác động, timeout, STOP, RESET, cảnh báo khí và heartbeat. Slave qua phiên reconnect giữ yêu cầu phục hồi. Profile Master cố định khóa lệnh tự động.

## Kiểm thử IPC và hồi quy

```powershell
python -m pytest -q --tb=short --basetemp <thu-muc-tam-moi> tests
```

Bộ hồi quy có trọng tâm gồm 199 bài, tất cả đã qua. Bộ kiểm thử IPC đưa frame V2 qua `HardwareAdapter`, `SerialManager`, `Runtime` và journal SQLite. ACK/STATE được thử riêng với RESULT; các case bổ sung bao gồm lệnh cũ, ID hoặc địa chỉ sai, thiếu ACK, timeout/partial write, reconnect, DHT invalid, PUT/PICK và lỗi ở bước cuối. Các test Serial mapping, Simulation recovery, gap controller và phê duyệt Server chạy trong bộ hồi quy. Dùng `--basetemp` với thư mục mới do thư mục tạm mặc định của pytest trên máy hiện tại bị từ chối truy cập.

Lượt chạy toàn bộ bộ test Python cho kết quả **435 qua, 2 lỗi**. Sau chỉnh sửa cuối về hiển thị tiến độ điều khiển, chạy lại 66 bài ESP32, lịch sử lệnh và health. Cả 66 bài qua.

Hai lỗi được tái hiện ở bản gốc `c9f12ff8` trong worktree độc lập: `test_both_launchers_use_shared_api_and_database` tại kiểm tra `/api/items/search?q=part` và `test_catalog_has_both_languages_and_matching_placeholders` cho khóa `productFilter.count`. Phần UI browser chưa chạy vì `RackOperationPanel.tsx`, `Dashboard.tsx` và `tests/esp32_ui_browser.cjs` có dấu xung đột đã tồn tại trong Git.

## Phần cần kiểm thử với mô hình thật

Chưa flash firmware hoặc phát lệnh làm chuyển động phần cứng. Các kết quả host dùng tín hiệu giả và các bài IPC dùng frame mô phỏng. Cần đo chiều quay, neutral, lực giữ sau detach, thời gian dừng và hành trình, phản ứng IR/MQ-2 thực, độ dội, trễ khi mất Wi-Fi/USB và tải đủ năm Slave. Xem [kiểm tra và vận hành](../../ESP32/README.md#4-kiểm-tra-và-vận-hành).
