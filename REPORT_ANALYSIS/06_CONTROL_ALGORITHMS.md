# Thuật toán điều khiển

## ESP32 theo thứ tự cố định

Địa chỉ 1 là cơ cấu tại Master, 2/3 từ Slave. OPEN/CLOSE 1 và 2 đi theo bảng cố định, OPEN/CLOSE 3 được `processCommand` định tuyến trực tiếp để bảo trì/chẩn đoán. Không có phép tính khe hở từ tọa độ, tự đóng toàn hệ khi chuyển vị trí hay planner tìm đường tránh va chạm. Trạng thái boot suy từng giá từ hai limit, hai công tắc cùng tác động = ERROR, cả hai nhả = UNKNOWN. RESET tính lại vị trí khi liên động cho phép.

| Đích | OPEN | CLOSE |
|---|---|---|
| 1 | 3 → 2 → 1 | 1 → 2 → 3 |
| 2 | 3 → 2 | 2 → 3 |
| 3 | gửi trực tiếp tới 3 | gửi trực tiếp tới 3 |

```text
processCommand(action, rack):
    xác thực cú pháp và rack 1..3
    xử lý PING, STATUS, STOP, RESET theo nhánh riêng
    kiểm liên động Master và sequence.active
    nếu rack == 3: gửi CMD trực tiếp; kết thúc
    lấy order trong beginSequence; ACK action rack đích
    bắt đầu bước đầu

startNextSequenceStep():
    ghi mốc thời gian và xóa ID remote mong đợi
    nếu Master đang lỗi: failSequence
    nếu giá local: kiểm busy, nếu limit đích đã ON thì hoàn tất bước
                 ngược lại phát PWM OPEN/CLOSE
    nếu giá remote: phát CMD và lưu ID; lỗi định tuyến thì failSequence

khi endpoint đến:
    remote phải là giá hiện tại và có ID đúng
    nếu trạng thái == đích: tăng chỉ số bước, chạy bước kế hoặc kết thúc

khi lỗi liên động / timeout:
    ngắt chuỗi, dừng local nếu đang chạy
    một số nhánh gửi STOP cho bước remote hiện tại
    in SEQUENCE_FAILED và ERROR cho rack đích
```

Ví dụ `OPEN 2`: ACK đích 2 phát khi bắt đầu; Slave 3 phải báo OPENED đúng ID trước khi Slave 2 nhận OPEN. `CLOSE 2`: 2 đạt CLOSED trước, 3 đóng sau. Do frame STATE của 2 đi lên trong khi toàn chuỗi có thể còn bước 3, endpoint rack đích không đồng nhất với hoàn tất toàn chuỗi. Khi người dùng chuyển mục tiêu từ 1 sang 2, firmware thực thi thứ tự của lệnh mới; không suy ra cần di chuyển lại rack 1. Khi chuỗi đang chạy, OPEN/CLOSE mới bị BUSY; STOP bất kỳ địa chỉ hợp lệ hủy chuỗi và dừng bước hiện tại, không hoàn tác bước đã xong. [Sequence](../ESP32/master_serial_01/src/main.cpp#L174), [dispatch](../ESP32/master_serial_01/src/main.cpp#L472).

| Trạng thái/cờ | Sự kiện và điều kiện | Kết quả |
|---|---|---|
| UNKNOWN/CLOSED/OPENED/STOPPED | OPEN/CLOSE hợp lệ, không fault, chưa ở limit đích | OPENING/CLOSING; bắt đầu thời gian giám sát, phát servo |
| Trạng thái đứng yên | Limit đích đã tác động | OPENED/CLOSED hoặc giữ endpoint, phát state theo nhánh |
| OPENING/CLOSING | Limit đích ON | Dừng servo, OPENED/CLOSED |
| OPENING/CLOSING | STOP | STOPPED nếu không fault, servo dừng |
| Bất kỳ | Hai limit cùng ON; hoặc nguy cơ Master | ERROR latching; stop, phát lỗi; Slave có thêm mất heartbeat khi chạy |
| OPENING/CLOSING | Quá timeout | ERROR OPEN_TIMEOUT/CLOSE_TIMEOUT |
| ERROR | RESET và điều kiện phục hồi đạt | Bỏ chốt lỗi, suy lại trạng thái tại limit |
| Sequence active | Đúng endpoint và ID / timeout / lỗi | Bước kế hoặc kết thúc / failSequence |

## Cơ khí Simulation

`GapMovementController` mô hình sáu giá không đổi thứ tự trong bảy slot, một khe. Reset đặt trạng thái theo `reset()`. `move_gap_to` và `_plan_positions` lập các bước di chuyển đến khe yêu cầu; `advance` tích phân quãng đường theo elapsed/speed và ngắt khi blocked hoặc lỗi; cơ khí chỉ xử lý bước đang hoạt động. OPEN, CLOSE/HOME và VENTILATE có mục tiêu khác nhau; VENTILATE phân bố khe giữa các giá. `enqueue` giữ lệnh theo queue, `_start_next_command` lấy kế tiếp và ghi event tiến trình. `resume/abort/home_recovery` kiểm fault_id, độ tin cậy vị trí và xác nhận theo đường phục hồi. Đây là thuật toán khác firmware thứ tự cố định. [Controller](../Simulation/gap_controller.py#L56), [hành động](../Simulation/gap_controller.py#L361), [sơ đồ](DIAGRAMS/firmware-control.mmd).
