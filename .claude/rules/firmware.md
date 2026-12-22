---
paths:
  - "ESP32/**"
---

# Firmware ESP32

Arduino trên PlatformIO. Giao thức, đấu nối và cách nạp: `ESP32/README.md`.

- Master (`master_serial_01`) là giá 1, cố định, nối IPC qua USB Serial V2 115200 baud. Slave là giá 2–6, nối Master qua Wi-Fi TCP.
- Mã Slave nằm ở `ESP32/common/`. Hai thư mục `slave_wifi_*` chỉ khác env mặc định; sửa ở `common/` là đủ.
- `ESP32/common/firmware_protocol.h` dùng cho cả Master và Slave. Sửa file này thì build lại cả hai và nạp đồng bộ các board.

## Điều kiện an toàn

- `AutomaticMovementEnabled` trong `master_config.h` đang là `false`: Master báo profile `MONITOR` và từ chối OPEN, CLOSE. Không tự đổi.
- E-Stop, đèn chuyển động, đèn lối đi và IR của Slave đang để chân `-1`. Không tự gán GPIO khi chưa có xác nhận đấu nối.
- Không nạp firmware hoặc gửi lệnh chuyển động nếu chưa được yêu cầu rõ.
- Sau khi khởi động, dừng, lỗi hoặc mất kết nối, hệ thống cần RESET thành công mới nhận OPEN, CLOSE.

## Khi sửa

- `loop()` không được chặn: không dùng `delay`, đọc Serial và TCP có giới hạn mỗi vòng.
- Mỗi thời điểm chỉ một giá di chuyển. Trình tự tính trong `sequence_planner.h`; mở giá `k` nghĩa là các giá từ `k` trở đi ở vị trí mở.
- Trả SUCCESS chỉ khi có đủ ACK và trạng thái đầu cuối đúng.
- Đổi khung Serial thì sửa cùng lúc `ipc_core/adapters.py`, `ipc_core/app/serial/serial_manager.py`, `ESP32/README.md` và test `tests/test_esp32_*.py`.
- IPC chờ kết quả ít nhất 70 giây. Tăng `SequenceTimeout` thì kiểm tra lại thời gian này.

## Build

```powershell
pio run -d ESP32/master_serial_01 -e master_test   # 3 giá; env master là 6 giá
pio run -d ESP32/slave_wifi_02 -e slave_2          # tới slave_6
```

Không thêm `-t upload`.
