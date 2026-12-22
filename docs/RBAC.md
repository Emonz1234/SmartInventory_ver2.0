# Phân quyền tài khoản Server

Server dùng `auth.User`, session và `auth.Group` của Django. Giới hạn quyền nghiệp vụ
nằm tại `Server/inventory/permissions.py`; `RolePermission` giữ phạm vi
REAL/SIMULATION/ALL của cơ chế hiện có. Một grant cũ không thể mở rộng quyền
ngoài ma trận của role. Danh tính và nhóm nghiệp vụ của người gọi luôn được
đọc từ database, không tin các trường tự khai báo trong payload.

## Migration và gán role

Chạy trong môi trường Server đã cấu hình database:

```powershell
python Server/manage.py migrate
```

Hoặc đối với triển khai Docker đang có:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm migrate
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build server worker web
```

Migration `0005_fixed_rbac_roles` chỉ chuẩn hóa dữ liệu nhóm/quyền; không đổi
schema tài khoản, mật khẩu, hàng hóa, lịch sử hay giao thức IPC. Quyền của các
nhóm Admin/Operator/Storekeeper được cập nhật theo ma trận. Superuser hiện có
được thêm nhóm Admin và luôn có quyền Admin theo cơ chế quản trị Django.
`is_staff` riêng lẻ không đủ để được coi là Admin.


**Vai trò và phân quyền** cho Admin xem chi tiết quyền theo nhóm chức năng,
tạo vai trò thuộc nhóm nghiệp vụ Operator hoặc Storekeeper, sửa tên và quyền
của vai trò khác. Admin không có nút sửa và API từ chối sửa vai trò Admin. 
Quyền chỉ lấy từ danh mục hiện có và không vượt giới hạn nghiệp vụ; quyền xem môi trường và cảnh báo ở cả hai nguồn là bắt buộc.
Nhóm nghiệp vụ không được đổi sau khi tạo. Form cho phép giữ hoặc thu hẹp phạm vi
REAL/SIMULATION/ALL của các quyền tùy chọn.

Tạo mới yêu cầu xác nhận tên và số quyền trước khi gửi API. Sửa vai trò yêu cầu
mật khẩu của chính Admin đang đăng nhập; backend gọi `check_password()` trên
tài khoản đó. Mật khẩu không được ghi vào audit. Mật khẩu sai trả 400 và không
đổi tên, quyền, audit thành công hoặc revision thiết bị. Thành công sẽ cập nhật
quyền kiểm tra ngay ở Server và tạo revision/signed grant qua luồng đồng bộ IPC
hiện có. IPC offline nhận quyền mới khi kết nối và đồng bộ lại.

Migration `0006_roledefinition` giữ nguyên membership, tên, mật khẩu và phạm vi
quyền đã có. Chạy migration trước khi dùng phiên bản mới:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml build server worker web migrate
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm migrate
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d server worker web
```

API `GET /api/permissions?editor=1` trả danh mục, giới hạn theo nhóm nghiệp vụ và
các quyền bắt buộc. `POST /api/roles` nhận `name`, `business_role`, `permissions`
(danh sách `{permission, scope}`). `PATCH /api/roles` thêm `id` và `password`;
không thay `business_role`. Các API này chỉ cho Admin; session và CSRF vẫn được
kiểm tra như các API hiện có. Khi gán tài khoản, `roles: [group_id]` hỗ trợ cả
vai trò mới và vai trò đã đổi tên.


## Cách ánh xạ chức năng hiện có

- Cấu hình IPC, gán tủ, cấu trúc tủ/rack, thông số kỹ thuật và ngưỡng cảnh báo
  thuộc Operator/Admin. Danh mục hàng hóa, kệ/bin, dung lượng và đặt giữ vị trí
  thuộc nghiệp vụ kho của Storekeeper/Admin.
- Storekeeper xem BUSY/FAULT, khả dụng, kết nối và đồng bộ trong projection kho
  để chọn vị trí an toàn; không truy cập API kỹ thuật, runtime event thô hay
  lịch sử lệnh thủ công. Operator xem lịch sử lệnh thủ công; không xem hàng hóa
  và lịch sử nghiệp vụ kho. Admin xem cả hai.
- Cả ba role xem `/api/environment`. API này chỉ trả các số đo môi trường được
  hỗ trợ, không kèm speed/displacement từ bản telemetry gộp. Storekeeper chỉ
  nhận cảnh báo môi trường tại `/api/alarms`; không xác nhận cảnh báo hoặc đổi ngưỡng.
- Nhật ký kiểm toán có thể chứa dữ liệu tài khoản và hàng hóa nên chỉ Admin xem.
- Nhập/xuất Server dùng `/api/operations` với PUT/PICK/ADJUST và các trường
  hàng hóa, bin, rack, số lượng. Server kiểm tra quyền, phạm vi, dữ liệu và các
  điều kiện online/serial/sync/pending/capacity/stock trước khi đưa lệnh vào outbox.
  `command_payload()` tự sinh OPEN cho nghiệp vụ này; người gọi không được cung
  cấp action, address, payload lệnh thô hoặc giả role. OPEN/CLOSE/VENTILATE/LIGHT
  gọi trực tiếp vẫn là lệnh thủ công và cần `cabinet.control`.
- Ghi nhận thủ công/chuyển/mượn/trả hàng vẫn đi qua `stock.transact()` như trước;
  RBAC không thay đổi thuật toán nghiệp vụ hoặc điều kiện an toàn.
- Các thao tác local IPC bảo trì/kiểm tra/phục hồi/dừng và điều khiển thủ công
  được kiểm tra `cabinet.control`; nhập/xuất local cần `inventory.move`.
  Nút vận hành tủ local dùng quyền điều khiển thay cho alias quyền tạo nghiệp vụ.
  Thuật toán thông gió tự động không bị thay đổi.
- Firmware REAL nhận 3 hoặc 6 rack theo bản build, không hỗ trợ VENTILATE/LIGHT.
  OPEN/CLOSE đang bị khóa ở profile `MONITOR` (`AutomaticMovementEnabled=false`).
  Server từ chối hai lệnh này cho IPC trước khi tạo outbox, kể cả với Admin;
  panel Server chỉ hiển thị OPEN/CLOSE cho REAL. Quyền không thay thế capability
  firmware hoặc các interlock. Thông gió hiện thực hiện trên Simulation.


## Kiểm thử

```powershell
$env:SERVER_TEST_SQLITE='1'
python Server/manage.py test Server.inventory.test_rbac Server.inventory.test_console Server.inventory.test_bootstrap Server.inventory.test_overview
python -m pytest tests/test_operator_rbac.py -q
npm.cmd run build --prefix Server/frontend
node tests/server_rbac_browser.cjs
```

## File thay đổi và kết quả xác minh

- Backend: `permissions.py`, `views.py`, `console.py`, `services.py`, `stock.py`,
  `monitoring.py`, `offline.py`, `admin.py` trong `Server/inventory`;
  `management/commands/bootstrap_inventory.py`, `management/commands/seed_demo_data.py`;
  migration `0005_fixed_rbac_roles.py`.
- Frontend Server: `src/main.jsx`, `src/Navigation.jsx`, `src/OperationsDashboard.jsx`,
  `src/RackCommands.jsx`. IPC: `ipc_core/operator_api.py`, `ipc_core/app/core/config.py`,
  `ipc_core/app/schemas/inventory.py`; frontend IPCSIM: `src/App.tsx`, `src/roleAccess.ts`,
  `src/components/Layout/Layout.tsx`, `Sidebar.tsx`, `src/components/RackOperationPanel.tsx`.
- Vận hành/tài liệu: `deploy/compose.yaml` thêm restart policy cho PostgreSQL;
  `docs/start_up_roles.md`, `docs/FIRST_TIME_CONFIG.md`, file này.
- Test: `Server/inventory/test_rbac.py`, `test_console.py`, `test_bootstrap.py`,
  `test_overview.py`, `test_server_commands.py`, `test_offline.py`, `test_mqtt_integration.py`;
  `tests/test_operator_rbac.py`, `test_inventory_schemas.py`, `test_edge.py`,
  `test_fault_occurrences.py`, `server_rbac_browser.cjs`, `local_roles_browser.cjs`.


.

## Bằng chứng kiểm thử trình sửa vai trò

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
