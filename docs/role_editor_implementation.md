# Cập nhật trang Vai trò và phân quyền

## Kết quả triển khai

- Bảng có STT theo thứ tự hiển thị (bắt đầu 1), tên, số quyền và thao tác.
  Danh sách hiện không phân trang; số quyền đếm mã quyền duy nhất, không đếm
  hai lần khi một quyền có hai phạm vi nguồn.
- Popup chi tiết hiển thị tên vai trò, chip quyền và phạm vi nguồn, nhóm theo
  chức năng với nhãn Việt/Anh. Đóng bằng X, Đóng, Escape hoặc click nền.
- Form tạo/sửa dùng danh mục quyền và giới hạn nghiệp vụ do backend cung cấp.
  Checkbox và chip có nút bỏ chọn; quyền bắt buộc được khóa và giải thích.
  Phạm vi REAL/SIMULATION/ALL hiện có được giữ khi mở form.
- Tạo mới có bước xác nhận tên và số quyền trước khi gửi API; hủy vẫn giữ form.
  Sửa yêu cầu nhập lại mật khẩu của Admin đang đăng nhập. Mật khẩu sai trả về
  form với lỗi cụ thể, giữ tên và các quyền, xóa ô mật khẩu để nhập lại.
- Khi có thay đổi chưa lưu, thao tác đóng mở xác nhận bỏ thay đổi. Khi gửi,
  nút lưu/xác nhận và thao tác đóng bị khóa; có thêm khóa đồng bộ chống gửi lặp.
- Native modal dialog giữ focus, khóa tương tác nền và trả focus về nút mở.
  Các trường có nhãn, có outline bàn phím; popup cuộn trong chiều cao màn hình.

## RBAC và dữ liệu

`RoleDefinition` gắn `auth.Group` với nhóm nghiệp vụ ổn định Operator hoặc
Storekeeper; tên vai trò có thể đổi mà không làm mất phân quyền. Vai trò mới
phải chọn một nhóm nghiệp vụ, nhóm này không đổi sau khi tạo. Nhóm tùy chỉnh cũ
không có định nghĩa vẫn bị từ chối như trước, không tự nâng quyền.

Giới hạn quyền tiếp tục nằm trong `ROLE_PERMISSIONS`. Operator không nhận quyền
kho, Storekeeper không nhận quyền điều khiển thủ công/thông gió. Mọi vai trò
được tạo/sửa phải giữ quyền xem môi trường và cảnh báo ở cả hai nguồn. Admin
luôn toàn quyền; API và UI đều chặn sửa vai trò Admin.

API kiểm tra session, CSRF và quyền Admin tại backend. Khi sửa, backend đọc lại
tài khoản Admin và dùng `check_password()` để so sánh với mật khẩu đã băm. Chỉ
ghi tên, nhóm nghiệp vụ và danh sách quyền vào audit, không ghi mật khẩu. Tên và
quyền được lưu trong cùng transaction với audit và luồng refresh thiết bị.

Thay đổi quyền có hiệu lực cho phiên Server đã đăng nhập và đi vào signed grant
qua cơ chế đồng bộ IPC hiện có. Bootstrap/seed không tạo lại vai trò đã đổi tên
hoặc phục hồi quyền tùy chọn đã thu hồi. Các vai trò mới có thể được gán trong
trang Người dùng; tên hiển thị được phân biệt với nhóm nghiệp vụ.

## Các file thay đổi trong tác vụ này

| File | Nội dung |
|---|---|
| `Server/frontend/src/RoleManagement.jsx` | Trang và các popup, nhóm quyền, xác nhận, mật khẩu, trạng thái lưu, focus |
| `Server/frontend/src/main.jsx` | Thay phần trang vai trò cũ bằng component mới, cập nhật bảng sau lưu |
| `Server/frontend/src/style.css` | CSS riêng cho trang, chip, form và popup responsive |
| `Server/inventory/models.py` | Model RoleDefinition |
| `Server/inventory/migrations/0006_roledefinition.py` | Schema và ánh xạ nhóm nghiệp vụ cho hai vai trò hiện có |
| `Server/inventory/permissions.py` | Đọc nhóm nghiệp vụ từ database, kiểm tra grant thật và bảo toàn chỉnh sửa khi bootstrap |
| `Server/inventory/roles.py` | Validation, xác minh mật khẩu, transaction cập nhật, audit và đồng bộ |
| `Server/inventory/console.py` | API danh sách/chi tiết, policy cho form, tạo/sửa và gán vai trò tùy chỉnh |
| `Server/inventory/admin.py` | Cho phép gán một vai trò tùy chỉnh hợp lệ trong form tài khoản Django |
| `Server/inventory/management/commands/seed_demo_data.py` | Tra cứu vai trò hệ thống bằng định nghĩa ổn định khi tên đã đổi |
| `Server/inventory/test_roles.py` | 7 kiểm thử API/RBAC chuyên biệt |
| `Server/inventory/test_rbac.py` | Cập nhật kỳ vọng validation theo API vai trò mới |
| `Server/inventory/test_console.py` | Cập nhật kỳ vọng 400 cho dữ liệu tạo vai trò không hợp lệ |
| `tests/server_roles_browser.cjs` | Các luồng chi tiết, tạo, hủy xác nhận, sửa đúng/sai mật khẩu và mobile |
| `tests/server_rbac_browser.cjs` | Policy/metadata và kỳ vọng nút tạo trong kiểm thử ba vai trò |
| `docs/RBAC.md` | Cơ chế, API và hướng dẫn cập nhật deployment |
| `docs/start_up_roles.md` | Migration mới và cách quản lý vai trò |
| `docs/role_editor_implementation.md` | Báo cáo này |

Repository đã có nhiều thay đổi chưa commit trước tác vụ. Danh sách này chỉ
mô tả phần thay đổi phục vụ trang vai trò, không nhận các thay đổi trước đó là
kết quả của tác vụ này.

## Kiểm tra

- `npm.cmd run build --prefix Server/frontend`: đạt.
- `makemigrations --check --dry-run`: không thiếu migration.
- Django system check: không có lỗi.
- PostgreSQL 16 tách biệt: 25 kiểm thử `test_roles` + `test_rbac` đạt; sau bước
  bổ sung kiểm tra lại quyền Admin, 7 kiểm thử `test_roles` chạy lại đều đạt.
- Browser với Chrome/Playwright: `server_roles_browser.cjs` và
  `server_rbac_browser.cjs` đều đạt, không có lỗi JavaScript runtime. Kiểm tra
  popup ở viewport 390 × 650, cuộn và khôi phục focus.
- Bộ hồi quy Server đầy đủ trên SQLite: 110 kiểm thử, 105 đạt và 5 bỏ qua
  theo cấu hình hiện có; không có lỗi. Log: `.tools/role-editor-server-tests.log`.
- `git diff --check`: đạt.

Kiểm thử browser sử dụng API giả lập có kiểm soát để kiểm tra tương tác và
trạng thái gửi. Việc xác minh mật khẩu, quyền truy cập, tính nguyên tử, phiên
đăng nhập hiện tại và signed grant được kiểm tra riêng với Django và PostgreSQL
thật trong môi trường thử nghiệm.

## Cập nhật bản Docker và giới hạn

Đã build và cập nhật các container server, worker, web; migration
`0006_roledefinition` đã áp dụng thành công trên database triển khai. Kiểm tra
HTTP và đối chiếu bundle đang phục vụ tại `http://localhost:8080` với bản build
đã kiểm thử. Khi cập nhật mã nguồn lần sau, PostgreSQL cần đang hoạt động và
`deploy/.env` phải khớp thông tin database, sau đó chạy đầy đủ từng dòng:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml build server worker web migrate
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm migrate
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d server worker web
```

Migration giữ nguyên tài khoản, mật khẩu và membership; không cần reset database.
Các container/network thử nghiệm riêng đã được dọn sau khi kiểm tra.

Không kiểm thử tác động trên phần cứng thật hoặc IPC đang offline. IPC chỉ nhận
quyền mới khi kết nối và đồng bộ lại; đây là giới hạn của cơ chế hiện có. Tên
vai trò tùy chỉnh hiển thị trên Server; giao thức IPC tiếp tục nhận nhóm nghiệp
vụ ổn định và danh sách quyền thực tế.
