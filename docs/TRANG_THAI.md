# Trạng thái dự án

Cập nhật 24/12/2026, nhánh `fix/dong-bo-bao-cao`. Sửa file này mỗi khi xong một việc hoặc chốt một quyết định: ghi kết quả hiện tại, xóa dòng không còn đúng, không chép lịch sử. Lịch sử xem `git log`.

## Đã chạy được

- Nhập, xuất, phê duyệt, phục hồi lỗi và làm việc khi mất kết nối trên IPCSIM và Simulation, theo test tự động.
- Phê duyệt tại IPC cho mọi lệnh OPEN, CLOSE từ Server, theo test với Serial giả lập.
- Giao diện IPC build được; số giá lấy từ khung `CAP` của firmware.
- Firmware build được cho 3 và 6 giá.

Chưa kiểm chứng: OPEN và CLOSE trên ESP32 thật; hai IPCSIM chạy cùng lúc đủ 22 nhóm; khóa đồng thời trên PostgreSQL.

## Lỗi đã biết

| Lỗi | Ảnh hưởng | Vị trí |
|---|---|---|
| Server từ chối `events.command_result` từ ESP32 vì thiếu `state`, rồi suy kết quả từ `STATE` | Lệnh thất bại có thể được ghi thành công; lệnh mở giá 1 hết hạn dù đã xong | `Runtime.report_hardware_command`; `mqtt.receive` |
| Server đòi bằng chứng kiểu cũ khi đối soát giao dịch từ ESP32 | Giao dịch thành CONFLICT | `offline.replay` |
| Đóng giá lỗi sau khi đã xác nhận hàng | Server không nhận được giao dịch. Nếu mất Serial thì IPC không nhận nhập, xuất mới, khởi động lại không hết | `TransactionService.observe_hardware`, `confirm`, `finish` |
| Master luôn báo giá 1 là `UNKNOWN` | Giao dịch ở giá 1 bị hủy sau khoảng 2 giây chờ xác nhận | `TransactionService.observe_hardware` |
| Lệnh đã gửi mà quá hạn bị ghi thất bại | Sai khi kết quả đến muộn, chủ yếu ở cấu hình 6 giá | `services.expire_operations` |
| Ngưỡng nhiệt độ, độ ẩm ở firmware và Server khác nhau | Cảnh báo không khớp | `master_config.h`; `monitoring.py` |
| Server cho sửa tồn kho khi thiết bị mất kết nối | Có thể lệch với IPC | `stock.transact` |

## Quyết định đã chốt

- Phần cứng thật gồm 1 Master và 2 Slave, dùng servo và công tắc hành trình để giả lập đóng, mở. Thiết kế cho 6 giá, thử thật 3 giá.
- IPC và IPCSIM dùng chung một luồng: Server gửi yêu cầu → người tại IPC phê duyệt → chuyển động → người tại IPC xác nhận hàng hóa → Server cập nhật tồn kho.
- Với IPC, phê duyệt cả OPEN và CLOSE từ Server. Lệnh thủ công cần `cabinet.control` hoặc `inventory.move`; lệnh hàng hóa cần `inventory.move`.
- Kết quả hàng hóa đã xác nhận phải được giữ và gửi về Server, kể cả khi đóng giá lỗi. Lỗi đóng giá ghi riêng.
- E-Stop dùng tiếp điểm thường đóng và cắt trực tiếp nguồn servo. Chưa đấu nối.
- `AutomaticMovementEnabled` giữ `false` cho đến khi đấu nối và kiểm tra xong E-Stop, IR trên các Slave.

## Không làm trong phạm vi hiện tại

Phiếu nhiều vật phẩm, giữ chỗ theo phiếu, hoàn thành từng phần, kiểm kê; VENTILATE và LIGHT trên ESP32.

## Test

Lệnh và kết quả nền: `.claude/skills/kiem-tra/SKILL.md`.
