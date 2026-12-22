---
paths:
  - "ipc_core/**"
  - "IPC/**"
  - "IPCSIM/**"
---

# IPC và IPCSIM

- `IPC/main.py` và `IPCSIM/main.py` cùng gọi `ipc_core/launcher.py`. Thay đổi trong `ipc_core/` hoặc `IPCSIM/frontend/` phải kiểm tra với cả hai giá trị `DEVICE_TYPE`.
- UI edge dùng chung nằm ở `IPCSIM/frontend/`, phục vụ tại `/ui/`. `IPC/` không có frontend riêng.

## Gửi lệnh

- Ghi ý định vào SQLite trước khi ghi Serial (`Store.execute`, `Store.execute_local`, `TransactionService.dispatch`). Không đảo thứ tự.
- Ghi Serial lỗi hoặc không rõ kết quả thì giữ trạng thái chưa xác định. Không tự gửi lại OPEN hoặc CLOSE, kể cả sau khi khởi động lại.
- Mọi lệnh đi qua `Runtime.send_checked` để kiểm tra interlock. Không gọi thẳng `serial_manager.send`.
- IPC chỉ chấp nhận kết quả khớp `command_id`. IPCSIM dựa vào snapshot của Simulation trong `recovery_service.py`.
- Địa chỉ Serial (`address`, `rack_code`) khác khóa `rack_id` của Server.

## Dữ liệu

- `edge_records` là bản sao từ Server, có thể bị thay toàn bộ khi nhận `sync.full`. `local_transactions` là nhật ký thao tác, không được xóa hoặc ghi đè khi đồng bộ.
- Còn giao dịch đang làm hoặc chưa đối soát thì chưa áp dụng snapshot (`LocalRepository.can_pull`).
- UI chỉ nhận trường được cho phép trong `operator_projection.py`. Thêm trường ở `api.py` mà không thêm ở đây thì UI không thấy.
- Kiểm tra quyền lại bên trong `operation_lock`, ngay trước khi tác động.

## Cấu hình và kiểm tra

- `HARDWARE_RACK_COUNT` (mặc định 6) phải khớp số giá firmware báo trong khung `CAP`; lệch thì lệnh bị từ chối.
- Khởi chạy IPC, IPCSIM thật sẽ mở cổng COM và dùng SQLite đang có dữ liệu. Để kiểm tra mã, dùng pytest.
- `npm run build` ghi đè `IPCSIM/frontend/dist`. Chỉ kiểm tra thì build ra thư mục tạm bằng `--outDir`.
