# Trạng thái dự án

Cập nhật 26/12/2026. Sửa file này mỗi khi xong một việc hoặc chốt một quyết định: ghi kết quả hiện tại, xóa dòng không còn đúng, không chép lịch sử. Lịch sử xem `git log`.

## Đã chạy được

- Nhập, xuất, phê duyệt, phục hồi lỗi và làm việc khi mất kết nối trên IPCSIM và Simulation, theo test tự động.
- Phê duyệt tại IPC cho mọi lệnh OPEN, CLOSE từ Server, theo test với Serial giả lập.
- Server nhận tiến trình và kết quả lệnh OPEN, CLOSE từ ESP32 (đang chạy, hoàn tất, lỗi), theo test với Serial giả lập.
- Người vận hành xác nhận kết quả hàng hóa của lệnh Server ngay tại IPC và IPCSIM; Server kiểm tra rồi mới cập nhật tồn kho, theo test nối hai phía bằng bản tin thật.
- Đối soát giao dịch từ ESP32, kể cả khi đóng giá lỗi, mất Serial hoặc IPC khởi động lại sau khi đã xác nhận hàng, theo test với Serial giả lập.
- Toàn bộ luồng lệnh hàng hóa (tạo, phê duyệt, chuyển động mô phỏng, xác nhận tại IPC, cập nhật tồn kho, mất kết nối) qua MQTT thật và PostgreSQL; khóa đồng thời trên PostgreSQL.
- Sao lưu và phục hồi thử dữ liệu Server và IPC bằng `tools/backup.py`.
- Giao diện IPC build được; số giá lấy từ khung `CAP` của firmware.
- Firmware build được cho 3 và 6 giá.

- Hai IPCSIM và Simulation chạy cùng lúc đủ 22 nhóm với Server thật: mọi nhóm trực tuyến, bản tin đến Server trung vị 2,8 giây. Sau một đợt dồn hàng nghìn bản tin, cần khoảng 5 phút để về mức này.

Chưa kiểm chứng: OPEN và CLOSE trên ESP32 thật; gửi lệnh trong lúc đủ 22 nhóm đang chạy.

## Lỗi đã biết

| Lỗi | Ảnh hưởng | Vị trí |
|---|---|---|
| Test `test_process_integration` (chỉ chạy khi bật `MQTT_INTEGRATION=1` với PostgreSQL) viết theo luồng cũ, thao tác tại IPC đi qua lệnh Server | Test không đạt; phần mềm không bị ảnh hưởng | `Server/inventory/test_process_integration.py` |
| `Outbox`, `Receipt`, `RuntimeEvent`, `EnvironmentStatus` không có bước dọn dữ liệu cũ; đủ 22 nhóm thì mỗi bảng thêm khoảng 13 dòng mỗi giây | Cơ sở dữ liệu lớn dần khi chạy nhiều ngày | `Server/inventory/mqtt.py`, `monitoring.py` |
| Mở nhiều trang IPC cùng lúc có thể hết kết nối SQLite (`QueuePool limit of size 5 overflow 10 reached`) | Một số yêu cầu đọc bị lỗi. Mới gặp khi chụp ảnh tự động nhiều trang | `ipc_core/app/database/database.py` |
| Trang Tổng quan và Kho hàng của IPC đếm "sắp hết hàng" theo hai cách: Tổng quan tính cả sản phẩm đã hết, Kho hàng thì không | Hai con số khác nhau với cùng dữ liệu | `ipc_core/operator_projection.py`, `IPCSIM/frontend/src/pages/InventoryWorkspace.tsx` |
| IPC coi mọi lần có người trong lối là lỗi, kể cả khi giá đứng yên và người vận hành vào lấy hàng | IPC hiện "có lỗi", Server tạo cảnh báo vật cản; 3 lần trong 30 phút thì khuyến nghị bảo trì. Tự hết khi lối trống | `ipc_core/runtime.py` (`record_serial`), `ipc_core/fault_service.py` |
| API lịch sử giao dịch của Server không trả đơn vị tính | Cột số lượng không có đơn vị | `Server/inventory/console.py` |

## Quyết định đã chốt

- Phần cứng thật gồm 1 Master và 2 Slave, dùng servo và công tắc hành trình để giả lập đóng, mở. Thiết kế cho 6 giá, thử thật 3 giá.
- IPC và IPCSIM dùng chung một luồng: Server gửi yêu cầu → người tại IPC phê duyệt → chuyển động → người tại IPC xác nhận hàng hóa → Server cập nhật tồn kho.
- Với IPC, phê duyệt cả OPEN và CLOSE từ Server. Lệnh thủ công cần `cabinet.control` hoặc `inventory.move`; lệnh hàng hóa cần `inventory.move`.
- Lệnh hàng hóa từ Server được xác nhận tại IPC (`events.operation_confirm`). Giao diện nhập, xuất của Server chỉ theo dõi; người có quyền chỉ kết luận trên Server khi IPC không xác nhận được (trang thao tác thiết bị, Chi tiết lỗi).
- Người yêu cầu hoặc người xác nhận lệnh nhập, xuất được đóng giá sau đó mà không cần `cabinet.control`.
- Kết quả hàng hóa đã xác nhận phải được giữ và gửi về Server, kể cả khi đóng giá lỗi. Lỗi đóng giá ghi riêng.
- Lệnh Server quá hạn: chắc chắn chưa gửi thì ghi thất bại; đã gửi thì chuyển sang chưa xác định, chờ kết quả đến muộn hoặc người có quyền kết luận. Trong lúc đó thiết bị không nhận lệnh mới từ Server.
- Server từ chối thay đổi tồn kho trực tiếp khi IPC quản lý vị trí đang ngoại tuyến. Ngoại lệ: IPC chưa từng đồng bộ (khai báo ban đầu), IPC đã bị tắt trên Server và tủ chưa gán IPC.
- Ngưỡng môi trường chung cho firmware và Server: bật cảnh báo từ 35 °C hoặc 80% RH, tắt từ 33 °C hoặc 75% RH, xét riêng từng thông số; DHT lỗi thì giữ trạng thái cũ. Đổi ngưỡng ở trang cài đặt Server chỉ đổi phía Server, mức tắt đi theo (thấp hơn 2 °C, 5% RH).
- E-Stop (LA38) dùng hai tiếp điểm: một NC cắt trực tiếp nguồn +5 V của servo, một NO báo tín hiệu cho Master (GPIO 27, LOW là đang nhấn). Chưa thử trên mạch thật.
- Chân GPIO của bản 3 giá đã chốt theo bảng trong `ESP32/README.md`. Master không lắp IR; Slave 2 canh lối 1-2, Slave 3 canh lối 2-3.
- `AutomaticMovementEnabled` giữ `false` cho đến khi kiểm tra xong E-Stop, IR trên các Slave.

## Không làm trong phạm vi hiện tại

Phiếu nhiều vật phẩm, giữ chỗ theo phiếu, hoàn thành từng phần, kiểm kê; VENTILATE và LIGHT trên ESP32.

## Test

Lệnh và kết quả nền: `.claude/skills/kiem-tra/SKILL.md`.
