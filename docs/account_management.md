# Quản lý tài khoản

Trang Users dùng `AccountManagement.jsx`, phân trang 10 dòng, STT theo vị trí hiển thị. Các nút thêm/sửa/xóa chỉ hiện với Admin. Form sửa hỗ trợ tên đăng nhập, email, mật khẩu mới tùy chọn, trạng thái và vai trò hiện có.

Luồng lưu: kiểm tra HTML và trùng dữ liệu trên bảng → gọi `/api/users?validate=1` chỉ để kiểm tra toàn bộ ràng buộc Django, không ghi dữ liệu → mở popup mật khẩu Admin → gửi POST/PATCH `/api/users` kèm `admin_password`. Backend kiểm tra lại dữ liệu và mật khẩu tại thời điểm ghi. Không có token xác nhận hoặc cơ chế ghi nhớ lần xác nhận trước.

Luồng xóa: xác nhận tên tài khoản → xác nhận mật khẩu Admin → DELETE `/api/users`. Hủy hoặc mật khẩu sai không thay đổi dữ liệu. Các bản ghi nghiệp vụ được giữ bằng cơ chế `PROTECT`; tài khoản có tham chiếu phải ngừng sử dụng thay vì xóa. Superuser tiếp tục được quản lý qua Django admin theo giới hạn có sẵn.

`accounts.py` kiểm tra quyền theo trạng thái database, khóa các tài khoản theo thứ tự trong transaction và xác minh mật khẩu của Admin đang đăng nhập bằng `check_password`. Không cho tự xóa/tự vô hiệu hóa hoặc làm mất Admin hoạt động cuối cùng. Audit chỉ chứa tên đăng nhập, email, trạng thái và role; không chứa mật khẩu. Sau khi thay đổi, cơ chế refresh thiết bị hiện có được gọi để đồng bộ quyền IPC.

Kiểm tra:

```powershell
$env:SERVER_TEST_SQLITE='1'
.venv/Scripts/python.exe -m django test Server.inventory.test_accounts Server.inventory.test_rbac Server.inventory.test_roles Server.inventory.test_console --settings=Server.settings
npm.cmd run build --prefix Server/frontend
node tests/server_accounts_browser.cjs
node tools/check-i18n.cjs
```

Kiểm thử trình duyệt dùng API giả lập để kiểm tra tương tác; kiểm thử Django dùng database SQLite tách biệt để kiểm tra API thực. Kiểm tra khóa đồng thời trên PostgreSQL và triển khai Docker cần thực hiện trên môi trường triển khai riêng.
