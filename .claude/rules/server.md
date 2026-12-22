---
paths:
  - "Server/**"
---

# Server

Phần này do thành viên khác của nhóm phụ trách. Trước khi sửa, nêu rõ file và lý do để người yêu cầu báo lại.

## Giao dịch và khóa

- Thứ tự khóa: `Device` (sắp theo `pk`) → `Operation` hoặc `Bin` → `Stock`. Khóa ngược thứ tự có thể gây deadlock.
- Thay đổi tồn kho, `Ledger` hoặc `InventoryTransaction`, `AuditLog` và `Outbox` phải nằm trong cùng một transaction.
- `offline.replay` không tự khóa thiết bị; nơi gọi phải giữ khóa `Device` trước.
- Không publish MQTT trực tiếp trong API. Ghi vào `Outbox` bằng `services.queue`, worker gửi.
- Dữ liệu edge nhìn thấy thay đổi thì gọi `services.refresh` để tăng revision và phát delta.

## Quyền và nghiệp vụ

- Kiểm tra quyền ở máy chủ bằng `permissions.require`, kèm nguồn dữ liệu (REAL hoặc SIMULATION). Ẩn nút trên UI không thay cho kiểm tra này.
- `cabinet.control`: điều khiển trực tiếp. `inventory.move`: nhập, xuất. Ngoại lệ duy nhất là `close_after_operation`.
- Mỗi thiết bị chỉ có một `Operation` chưa kết thúc.
- `request_key` chống tạo trùng: gửi lại cùng nội dung trả về bản ghi cũ, khác nội dung thì từ chối.
- PUT, PICK, ADJUST được gửi xuống thiết bị dưới dạng OPEN. Hoàn tất cơ khí chưa làm thay đổi tồn kho; phải qua `confirm_operation`.
- `PhysicalTransaction` là bằng chứng, giữ lại cả khi đối soát bị CONFLICT.

## Kiểm tra

- Test dùng SQLite khi đặt `SERVER_TEST_SQLITE=1`. SQLite không kiểm chứng được khóa dòng; test khóa cần PostgreSQL và sẽ bị bỏ qua.
- Đổi model thì tạo migration mới, không sửa migration cũ.
- Chuỗi giao diện nằm ở `Server/frontend/src/locales/`; kiểm tra bằng `node tools/check-i18n.cjs`.
