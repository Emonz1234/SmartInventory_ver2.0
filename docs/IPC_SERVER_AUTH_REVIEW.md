# Rà soát tài khoản và phân quyền Server → IPC

Ngày: 29/10/2026. Phạm vi: source hiện tại của Server, IPC, IPCSIM và frontend dùng chung.

> Cập nhật 30/10/2026: phần 5 là kết quả rà soát ban đầu. Người dùng đã chốt lại phạm vi A/B/C,
> cho phép giữ hash offline và lọc response operator. Xem triển khai hiện tại tại
> [IPC_SERVER_AUTH_IMPLEMENTATION.md](IPC_SERVER_AUTH_IMPLEMENTATION.md).

**Kết quả: đã sửa các phần độc lập trong phạm vi cho phép; chưa đáp ứng toàn bộ mục tiêu.**
Cơ chế hiện hữu sao chép password hash để đăng nhập offline và trì hoãn snapshot khi còn giao dịch local.
Không thể tuyên bố đã xác thực trực tiếp với Server hoặc thu hồi quyền tức thời. Những thay đổi cần duyệt nằm ở cuối báo cáo.

## 1. Luồng đã xác minh từ source

| Điểm | File / hàm thực tế | Hành vi |
|---|---|---|
| API tài khoản | `Server/inventory/console.py:console`, resource `users`; `accounts.py:save_account` | `/api/users` dùng Django User; kiểm tra Admin, mật khẩu Admin khi ghi, membership đúng một role; gọi `refresh(device)` sau cập nhật. Không gọi API ghi này trong lần rà soát. |
| API vai trò | `Server/inventory/roles.py:save_role`, `role_row` | `/api/roles` dùng Group, RoleDefinition và RolePermission; kiểm tra giới hạn nghiệp vụ rồi refresh thiết bị. |
| Quyền hiệu lực | `Server/inventory/permissions.py:account_role`, `allowed`, `sources`, `require` | Đọc lại User đang active trong DB; xét business role, trần quyền và scope REAL/SIMULATION/ALL. Superuser theo quy tắc Admin có sẵn. `is_staff` không tự cấp quyền. |
| Quyền riêng Django | `Server/inventory/views.py:session` và `permissions.py:allowed` | `/api/session` trả cả Django `permissions` và business `grants`; quyền nghiệp vụ không dùng riêng `get_all_permissions()`. Không tìm thấy user-specific business grant trong checker này. |
| Dữ liệu quyền gửi edge | `Server/inventory/offline.py:auth_records` | Chọn các quyền edge đã có bằng `allowed(user, permission, source(device_type))`; không suy diễn từ tên role trên IPC. Tài khoản inactive bị loại khỏi snapshot. |
| Định danh | `auth_records` → record `auth:<User.pk>` → `AuthService.identity` | ID số `auth.User.pk` của Server là định danh ổn định của operator. Username chỉ dùng cho lần nhập thông tin đăng nhập và hiển thị. |
| Đồng bộ | `services.py:records_for`, `refresh`, `full_snapshot`; `mqtt.py:receive` | Full/delta có revision, checksum, dataset thiết bị; `status.hello` gọi refresh và trả ready. Thay đổi tài khoản/role dùng chính outbox hiện hữu. |
| Điểm nhận | `ipc_core/runtime.py:Runtime.start`, `receive`; `sync_service.py:SyncService`; `store.py:Store.apply` | MQTT subscribe `inventory/v1/<DEVICE_ID>/down/+`; kiểm tra envelope/identity, handshake, checksum/batch/revision trước khi áp dụng local records. Không thêm topic, polling hoặc transport mới. |
| Khởi động IPC | `IPC/main.py` → `ipc_core/launcher.py:main` → `ipc_core/api.py` | IPC và IPCSIM dùng chung backend, frontend build từ `IPCSIM/frontend`. Không chạy launcher trong quá trình rà soát. |
| Đăng nhập operator | `ipc_core/operator_api.py:login`; `auth_service.py:login` | `/api/operator/login` xác minh password với snapshot local. Không gọi Server để xác thực trực tiếp, kể cả khi Server online. |
| Phiên operator | `operator_api.py:sessions`, `session`, `current_session` | Token ngẫu nhiên opaque, lưu map RAM gồm identity, version và hạn 8 giờ monotonic; header `X-Operator-Session`. Không phải JWT chứa quyền. Mỗi request operator đối chiếu version hiện tại trong local snapshot. Restart backend làm mất các phiên RAM. |
| Token thiết bị | `ipc_core/api.py:ownership` | `Authorization: Bearer EDGE_API_TOKEN` là lớp truy cập edge, không phải danh tính người thao tác. Các API đọc được bổ sung gate bên dưới cần cả operator session. |
| UI | `IPCSIM/frontend/src/App.tsx`, `roleAccess.ts`, `components/Layout/Sidebar.tsx` | Route và menu dựa trên permission do edge trả về. Tái sử dụng kiểm tra phiên mỗi 5 giây đã có. |

`auth_records` hiện còn thêm hai alias `inventory.add_operation`, `inventory.change_operation` khi có
`inventory.move`. Lần sửa này không thêm alias hoặc thay đổi danh sách quyền Server. Chỉ sửa nơi UI dùng nhầm alias cho lệnh tủ.

## 2. Luồng thực thi và phản hồi thiết bị

**Từ Server:** `services.create_operation` kiểm tra `cabinet.control` cho lệnh trực tiếp,
`inventory.move` cho nghiệp vụ kho, cùng scope và các điều kiện vận hành. `command_payload` và outbox
gửi `command.execute`; `Runtime.receive` → `Store.execute` → `Runtime.send_checked`.
Danh tính kết nối MQTT của thiết bị không được dùng làm tài khoản operator local.

**Từ IPC:** `operator_api.operate/confirm/finish_operation` dùng ID của session và
`inventory.move` → `TransactionService.start/confirm/finish`; `device_command` dùng
`cabinet.control` → `Store.execute_local` → `Runtime.send_checked`.
Kiểm tra/phục hồi Simulation dùng `simulation_check`, `simulation_recovery`, `simulation_stop`;
xác nhận đã xem bảo trì dùng `acknowledge_maintenance`. Không lấy user ID/role từ payload để cấp quyền.

**Đường Serial:** `ipc_core/app/serial/serial_manager.py:SerialManager.send_domain`
→ `HardwareAdapter.encode` trong `ipc_core/adapters.py` → Serial.
`esp32_master_serial/src/main.cpp:processCommand` xử lý OPEN/CLOSE/STOP/RESET/STATUS/PING;
firmware kiểm tra địa chỉ local và các interlock. Đây là thiết bị thực thi, không chứa tài khoản người dùng.
Parser/listener → `Runtime.record_serial` → journal/reconcile/telemetry là đường nhận phản hồi.
IPCSIM dùng adapter/recovery Simulation riêng đang có.

Không thay đổi byte lệnh, payload, topic, cấu hình Serial/MQTT, timeout, interlock, thuật toán kho,
điều kiện hoàn tất, STOP tự động hoặc việc phục hồi tác vụ đang chạy.

## 3. Lỗ hổng tìm thấy và phần đã sửa

| Vấn đề | Thay đổi |
|---|---|
| `CabinetDetail` kiểm tra `inventory.add_operation` cho lệnh tủ | Đổi sang `cabinet.control`, khớp `operator_api.device_command` và Server `create_operation`. |
| UI khôi phục permission/name từ localStorage | Chỉ khôi phục opaque session token; identity/quyền phải qua `/operator/session` và kiểm tra cấu trúc. Gỡ cache permission/name cũ. |
| Xác minh phiên lỗi kết nối vẫn giữ quyền UI | Xóa quyền RAM, tên và cache query/draft UI; chặn thao tác đến khi lần kiểm tra phiên sẵn có thành công. Không tự cấp quyền khi thiếu dữ liệu. |
| Cache query/draft có thể đi qua tài khoản kế tiếp | Hủy query và xóa QueryClient cache, xóa draft `inventory-workflow` khi logout, invalidation, đổi tài khoản hoặc thay đổi identity. Không xóa journal/tác vụ dưới backend. |
| Handler async có thể giữ quyền/session cũ | Interceptor kiểm tra permission và đúng session ngay trước POST operator, dùng checker nhỏ trong `operatorSession.ts`. Backend vẫn kiểm tra độc lập. |
| Request đợi operation lock có thể tiếp tục sau khi logout/đổi version | Kiểm tra lại session/version/quyền sau khi lấy lock, trước gọi tầng thực thi. Kiểm tra HTTPException được giữ đúng 403, không đổi thành lỗi Serial 503. |
| Quyền snapshot sai kiểu có thể được xử lý như container hợp lệ | `AuthService.authorize` chỉ nhận danh sách các chuỗi permission; còn lại từ chối. |
| Lỗi đọc DB snapshot không có phản hồi có kiểm soát | Trả 503 với thông báo chung, không trả thông tin DB và không dùng cached identity để cấp quyền. |
| API đọc kho/môi trường/fault chỉ có token thiết bị | Middleware bổ sung gate cho các đường đọc có căn cứ rõ; frontend dùng lại header operator hiện có. URL và response thành công giữ nguyên. |
| Hai tab đổi account/phiên | Xử lý sự kiện storage của trình duyệt; xóa quyền/cache và xác minh session mới. Phản hồi 403 của session cũ không tự thu hồi session khác trong interceptor. |

Gate đọc đã bổ sung:

| Đường dẫn hiện hữu | Permission |
|---|---|
| `/api/items[/…]`, `/api/inventory[/…]`, `/api/bins[/…]`, `/api/transactions[/…]` | `inventory.view` |
| `/api/environment[/…]`, `/api/telemetry/environment[/…]`, `/api/history[/…]` | `environment.view` |
| `/api/faults[/…]` | `cabinet.control`, cùng gate trang faults/bảo trì và acknowledgement local hiện có |

Các nút nhập/xuất, mở rack, HOME và tiện ích tủ được ẩn khi không có quyền tương ứng.
Handler kho, kiểm tra lỗi và reset cũng kiểm tra quyền; interceptor không thay thế checker backend.
Không thay đổi cách các thông báo fault/an toàn hiện lên hoặc tự tạo quyền bypass STOP.

## 4. Thời điểm cập nhật quyền: giới hạn thực tế

1. Account/role API của Server cập nhật device revision và outbox theo code đã có.
2. IPC nhận full/delta qua MQTT, nhưng chỉ áp dụng khi `SyncService.accept_master` và
   `LocalRepository.can_pull` cho phép. `can_pull` từ chối khi còn transaction active hoặc
   transaction COMPLETED chưa SYNCED; snapshot còn phải đạt revision floor.
3. Sau khi snapshot mới được áp dụng, request operator tiếp theo phát hiện `version` khác
   hoặc không còn tài khoản và trả 403. UI nhận thấy qua request API hoặc kiểm tra phiên mỗi 5 giây.
4. **Cơ chế hiện tại yêu cầu đăng nhập lại khi version đổi**, cho cả cấp thêm và thu hồi quyền,
   đổi username/password. Không có refresh token hoặc cập nhật nóng quyền trong phiên.
5. Khi offline, hoặc snapshot bị hoãn bởi journal/lỗi đối soát, IPC vẫn có thể sử dụng quyền
   snapshot cũ. Không có SLA hữu hạn cho việc tiếp nhận quyền mới. Hạn phiên 8 giờ không
   giải quyết hoàn toàn: tài khoản vẫn có thể đăng nhập lại bằng snapshot cũ.
6. `status.lease` (35 giây) xác định kết nối/revision thiết bị; **không phải lease quyền người dùng**.
   Không dùng nó như chứng minh tài khoản còn active trên Server.

Lần sửa này không tách quyền khỏi barrier journal và không ép dừng/hủy transaction khi quyền đổi.
Đổi chính sách đó có thể ảnh hưởng thao tác đóng rack/hoàn tất sau thu hồi quyền, cần quyết định nghiệp vụ trước.

## 5. Những phần chưa đáp ứng, cần duyệt cụ thể

### A. Không sao chép password hash

**Source hiện tại mâu thuẫn yêu cầu:** `offline.auth_records` đưa `user.password` vào
`password_hash`, `services.records_for` đưa vào snapshot/outbox, `Store.apply` lưu record auth,
`AuthService.login` xác minh hash local. Đây không phải cơ chế mới được tạo trong lần sửa này.
Không đọc, xuất hoặc đồng bộ dữ liệu tài khoản thật trong lần rà soát; test chỉ dùng tài khoản fixture tạm.

Không tự xóa hash hiện có hoặc bỏ field vì sẽ đổi payload và làm mất đăng nhập offline.
`Store.public_records` đã loại auth khỏi API snapshot công khai; điều đó **không có nghĩa hash không được lưu local**.

**Đề xuất để duyệt:** dùng lại `OperatorClient` và API Server `/api/session` cho login/xác minh online,
giữ cookie phiên Server chỉ trong RAM IPC. API Server hiện chưa trả `User.pk`; bổ sung `id` ổn định
vào response session là thay đổi contract cần duyệt. Dùng business `grants` theo scope thiết bị,
không dùng Django `permissions` hoặc tên role. Bỏ `password_hash` khỏi snapshot là thay đổi payload cần duyệt.
Phải chọn chính sách đăng nhập/thao tác offline trước khi thực hiện; không tự thêm bộ tài khoản offline khác.
Không tự dọn dữ liệu hash đã lưu trong DB/outbox/snapshot cũ.

### B. Thu hồi quyền trong lúc offline/transaction đang chạy

**Đề xuất để duyệt:** chọn xác minh phiên Server trước thao tác mới khi online; hoặc thiết kế
cập nhật quyền chỉ trong RAM từ snapshot xác minh đầy đủ, tách khỏi barrier dữ liệu kho.
Phải chốt quyền hoàn tất/đóng rack/STOP khi tài khoản bị thu hồi và khi không thể liên hệ Server.
Không thêm endpoint, lease, MQTT topic, polling hay tự dừng thiết bị trong lần sửa này.

### C. API tổng hợp và quyền đọc kỹ thuật

Các API chưa tách dữ liệu theo operator gồm `/api/device/snapshot`, `/api/system/health`,
`/api/dashboard/summary`, `/api/operations/pending`, `/api/cabinets`, `/api/cabinets/{id}/racks`,
`/api/racks`, `/api/rack/{address}`, `/api/summary`, `/api/operation`, `/api/telemetry/operation`,
`/api/breakdown`, `/api/telemetry/breakdown` và các đường chẩn đoán thiết bị.
Chúng vẫn dựa trên token thiết bị. Vì vậy **chưa đóng toàn bộ đường đọc vòng qua menu**.

Đặc biệt InventoryWorkspace cần cabinet/rack/snapshot cho vị trí kho; Operation/System cần dữ liệu
kỹ thuật từ cùng các payload. Đòi đồng thời tất cả permission sẽ làm mất chức năng hợp lệ; cho phép
một trong các permission vẫn lộ dữ liệu ngoài phạm vi.

**Đề xuất để duyệt:** giữ URL và kiểu cấu trúc hiện có nhưng lọc trường/danh sách theo quyền hiệu lực:
`inventory.view` cho sản phẩm/tồn/vị trí kho; `ipc.view` cho event kỹ thuật/lịch sử lệnh;
`cabinet.view` cho topology; `environment.view` cho số đo môi trường. Cần duyệt thay đổi nội dung payload
và xác định rõ projection kho được phép thấy những trường trạng thái tủ/rack nào.
Giữ riêng chẩn đoán service cần token thiết bị; không coi đó là quyền của operator.
Không tự bổ sung permission cho health tổng hợp, emergency/offline hoặc chức năng chưa có mapping Server rõ ràng.

`IPCSIM/frontend/src/store/authStore.ts` còn hierarchy role legacy và identity `edge-viewer`;
chỉ thấy `pages/Maintenance.tsx` dùng nó, còn route `/maintenance` thực tế render `System` qua `App.tsx`.
Không dùng store legacy này trong cơ chế mới; không kết luận rằng trang Maintenance cũ có handler vận hành thật.
Model SQLAlchemy `users` legacy cũng còn trong source, nhưng AuthService đang đọc `edge_records`, không tạo tài khoản local ở đây.

## 6. File thay đổi trong lần thực hiện này

| File | Mục đích |
|---|---|
| `ipc_core/auth_service.py` | Từ chối permission sai cấu trúc. |
| `ipc_core/operator_api.py` | Gate đọc có căn cứ; tái kiểm tra trước thực thi sau lock; xử lý snapshot DB lỗi. |
| `ipc_core/api.py` | Gọi gate đọc qua middleware, dùng threadpool cho truy cập snapshot đồng bộ. |
| `IPCSIM/frontend/src/operatorSession.ts` | Identity/quyền đã xác minh trong RAM và ánh xạ lệnh operator hiện hữu. |
| `IPCSIM/frontend/src/api/client.ts` | Header session dùng chung, chặn dispatch thiếu quyền, xử lý 401/403. |
| `IPCSIM/frontend/src/App.tsx` | Restore/verify/logout/switch tài khoản, loại cache quyền cũ, xóa cache query/draft UI. |
| `IPCSIM/frontend/src/pages/CabinetDetail.tsx` | Dùng đúng `cabinet.control` cho lệnh tủ. |
| `IPCSIM/frontend/src/pages/InventoryWorkspace.tsx` | Kiểm tra quyền ở handler, ẩn nút nhập/xuất không được phép. |
| `IPCSIM/frontend/src/components/RackOperationPanel.tsx` | Kiểm tra handler check/reset, ẩn điều khiển không được phép. |
| `tests/test_operator_rbac.py` | Mock phiên, thu hồi khi chờ lock, expiry/logout/locked account, đọc trực tiếp và lỗi snapshot. |
| `tests/test_fault_occurrences.py` | Fixture kiểm tra gate đọc fault mới, giữ kiểm tra acknowledgement. |
| `tests/local_roles_browser.cjs` | Bổ sung ID ổn định vào fixture session, khớp response thật. |
| `tests/esp32_ui_browser.cjs` | Fixture session đầy đủ; kiểm tra luồng OPEN cũ còn hoạt động và nút bị ẩn khi thiếu cabinet.control. |
| `tests/ipc_session_checks.cjs` | Test module quyền RAM, dữ liệu sai kiểu, không suy diễn role, cách ly tài khoản. |
| `tests/ipc_session_browser.cjs` | Test restore/cache giả, lỗi xác minh/phục hồi, đổi tab/account, thu hồi phiên. |
| Báo cáo này | Ghi nhận luồng, bằng chứng, giới hạn và đề xuất duyệt. |

Repository đã có nhiều thay đổi trước yêu cầu này; bảng chỉ mô tả phần sửa lần này, không quy toàn bộ git diff thành công việc mới.

## 7. Kiểm chứng

Không mở kết nối Serial/MQTT thật, không gọi API tạo/sửa account thật, không đọc token/password thật,
không chạy launcher hay restart container/IPC. Không sửa schema/migration/seed/cấu hình kết nối.

| Lệnh / phạm vi | Kết quả |
|---|---|
| `.venv/Scripts/python.exe -m pytest tests/test_operator_rbac.py tests/test_edge.py tests/test_fault_occurrences.py -q` | 66 passed; fixture SQLite tạm và mock. |
| `.venv/Scripts/python.exe -m pytest tests/test_esp32_adapter.py tests/test_esp32_commands.py tests/test_esp32_workflow.py -q` | 53 passed; Serial mock, kiểm tra packet/ACK/endpoint/STOP, không mở COM thật. |
| `SERVER_TEST_SQLITE=1` với Django test `test_rbac test_roles test_accounts test_offline --noinput` | 65 tests OK; Server DB SQLite in-memory và edge DB tạm. Không dùng PostgreSQL triển khai. |
| `node tests/ipc_session_checks.cjs` | PASS. |
| `npm.cmd run build --prefix IPCSIM/frontend` | PASS TypeScript + Vite; còn cảnh báo chunk > 500 kB. |
| `node tests/local_roles_browser.cjs` | PASS menu/route ba nhóm, API bị mock toàn bộ. |
| `node tests/ipc_session_browser.cjs` | PASS session/cache/switch/revocation; không phát POST vận hành. |
| `node tests/esp32_ui_browser.cjs` | PASS nút OPEN gửi đúng API/payload và theo dõi hoàn tất từ phản hồi mock; tài khoản chỉ xem không thấy nút điều khiển. Mọi API đều bị intercept, không nối IPC thật. |
| `git diff --check` trên các file liên quan | Không có lỗi whitespace. |

Đã kiểm tra luồng allowed giữ nguyên payload/kết quả trên mock; kiểm tra quyền vừa đổi ở Server bằng
test role/signed grant hiện có, inactive bằng test đồng bộ offline và invalidation local bằng mock API.
Chưa kiểm chứng end-to-end qua broker/IPC/ESP32 thật; không tuyên bố độ trễ thu hồi thực tế hoặc an toàn
vận hành thiết bị thật từ kết quả fixture. Các hạng mục A/B/C chưa được triển khai.
