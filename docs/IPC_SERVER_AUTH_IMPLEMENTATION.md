# Triển khai A/B/C: tài khoản Server và quyền trên IPC

Cập nhật 30/10/2026 theo phạm vi đã được chốt sau báo cáo rà soát.

## Kết quả và luồng thực tế

Đã bổ sung xác thực Server khi online, giữ đăng nhập/hash/snapshot offline hiện hữu,
và áp dụng gate cùng projection cho các API HTTP phục vụ operator. Không thực hiện loại bỏ hash.
Không sửa schema/migration/seed, cấu hình broker/topic/port, thuật toán kho/điều khiển hoặc lưu/gửi bù.

`operator_api.login` → `operator_identity.online_login` → `OperatorClient.login` dùng GET/POST `/api/session`
qua `SERVER_URL` đã có. `Server/inventory/views.py:session` bổ sung `id` từ User.pk; các trường cũ giữ nguyên,
anonymous có `id: null`. `server_identity` lọc business grants REAL cho IPC, SIMULATION cho IPCSIM hoặc ALL.
Không dùng tên role hoặc Django permissions để suy ra quyền. Cookie/CSRF nằm ở backend IPC, riêng từng phiên.

`operator_api.session/authorize` xác minh Server khi online trước khi đọc/thực thi; kiểm tra lại sau operation lock,
và kiểm tra phiên có còn tồn tại sau lúc chờ HTTP. Phiên opaque vẫn có hạn 8 giờ như trước.
Logout xóa phiên/cookie backend và cache UI, không xóa master/journal/outbox hay dừng sync.
Nếu MQTT báo online nhưng SERVER_URL trống, trả 503; không đoán địa chỉ hoặc tự coi là offline.
IPC/.env.example và IPCSIM/.env.example đã có SERVER_URL; không sửa cấu hình thực tế.

| Kết quả liên hệ Server | Hành vi |
|---|---|
| Đúng credentials/session/ID | Dùng business grants đúng nguồn thiết bị. |
| Sai credentials, 401/403, account/session không hợp lệ | Từ chối; không fallback offline trong request đó. |
| Thiếu permission | Từ chối thao tác/đọc; không lấy quyền role/Django để bù. |
| HTTP 5xx, TLS lỗi, dữ liệu phiên sai cấu trúc | Trả lỗi; không coi là mất mạng. |
| Connection error/timeout, không có phản hồi HTTP | Có thể dùng đường offline hiện có. |

Offline login mới dùng AuthService.login với auth record/hash đã sync. Phiên đã xác minh online
dùng quyền Server gần nhất trong RAM khi mất kết nối; snapshot kho cũ không ghi đè context này.
Phiên bắt đầu offline không có cookie Server: khi Server trả lời lại, yêu cầu đăng nhập online,
không giữ password để tự đăng nhập hoặc coi cookie anonymous là operator. Khi một phiên có ID đã biết
bị Server làm mất hiệu lực, ID đó bị chặn offline trong RAM cho đến lần xác thực Server thành công.
Không ghi deny-list mới xuống DB và không mở rộng phân phối hash.

## Quyền và barrier kho

`operator_identity.refresh_online` đọc `/api/session` trực tiếp, không đợi LocalRepository.can_pull,
không gọi Store.apply và không đổi revision kho. UI tiếp nhận bằng kiểm tra phiên mỗi 5 giây đã có;
không thêm endpoint, timer/polling, WebSocket, lease hoặc MQTT topic.

Sau lỗi mạng thật, các request đọc dùng lại kết quả offline để không xếp hàng timeout cho từng bảng.
Request `/api/operator/session` theo lịch kiểm tra có sẵn và kiểm tra ngay trước thực thi luôn thử Server lại.
Một phản hồi HTTP/TLS lỗi không giữ trạng thái “mất mạng” để né kết quả từ chối.

`auth_service.operator_authority` là context RAM theo request. TransactionService tiếp tục dùng
AuthService.authorize; context cung cấp quyền Server, còn signed replay grant vẫn lấy từ snapshot thiết bị.
Nếu inventory.move mới được cấp nhưng signed grant chưa sync, bắt đầu giao dịch local bị từ chối với
thông báo chờ grant. Không tự ký credential, sửa payload giao dịch hoặc bỏ barrier.

Máy–máy giữ nguyên: services.refresh/full_snapshot → MQTT outbox → Runtime.receive →
SyncService.accept_master → Store.apply/project. Quyền của người đang mở UI không cắt snapshot này.
SyncService.next_message/acknowledge và offline.replay tiếp tục dùng transaction ID ổn định,
chữ ký, scope, chứng cứ và kiểm tra quyền tài khoản gốc. Dữ liệu bị từ chối đối soát được giữ để xử lý,
không xóa vì tài khoản đã bị khóa. Không viết lại thuật toán chống trùng/đối soát.

| Trạng thái / hành động | Quy tắc giữ nguyên |
|---|---|
| PREPARED / EXECUTING / UNCERTAIN | Không dừng/hủy vì đổi quyền; observer/interlock/endpoint vẫn chạy ở backend. |
| AWAITING_CONFIRMATION → xác nhận hàng | Cần inventory.move; bị thu hồi thì từ chối, không tạo ngoại lệ. |
| CONFIRMED / DECISION → KEEP_OPEN hoặc CLOSE | Vẫn cần inventory.move qua finish_operation. |
| OPEN/CLOSE/HOME/RESET thủ công | cabinet.control và điều kiện vận hành hiện có. |
| STOP operator / Simulation STOP | cabinet.control, không thêm bypass. |
| STOP tự động do timeout/interlock/checkSafety firmware | Không sửa, không phụ thuộc HTTP session hoặc logout. |
| COMPLETED chưa ACK / FAILED đối soát | Giữ transaction/chứng cứ/retry/lỗi; không tự phát lại lệnh vật lý. |

Cần quyết định riêng: ai tiếp quản hoàn tất/đóng rack khi người ban đầu bị thu hồi, STOP khi không còn
operator được phép, xử lý UNCERTAIN và replay bị từ chối vì tài khoản gốc mất quyền.
Không tự đổi chủ giao dịch/actor trong journal. Một operator khác đã có quyền vẫn đi qua quy tắc
tiếp quản sẵn có của TransactionService; không có quyền ngoại lệ mới.

## API operator, phạm vi đối tượng và trường dữ liệu

api.ownership giữ EDGE_API_TOKEN, rồi authorize_read kiểm tra operator và operator_projection.project
lọc response. Scope lấy từ topology/identity thiết bị trong backend. Header/query tự khai báo “internal”
không chọn được chế độ máy–máy. Đồng bộ nội bộ được xác thực bằng danh tính TLS/MQTT riêng đang có;
HTTP snapshot công khai không là đường sync nội bộ.

Token thiết bị đơn lẻ chỉ dùng bootstrap GET `/` hoặc `/api/system/health` trả device_id/device_type;
không lấy được dữ liệu kho/kỹ thuật. Không API mới nào phát token thiết bị cho frontend để thay quyền operator.
Response operator đặt Cache-Control: no-store. Diagnostics lỗi IPC không giữ Axios config/body chứa credentials.

| Nhóm dữ liệu/URL | Gate và projection |
|---|---|
| items, inventory, bins, transactions, operator/operations | inventory.view; dữ liệu kho/vị trí/journal trong scope; không có signed authorization/evidence kỹ thuật thô. |
| cabinets, cabinets/{id}/racks | cabinet.view cho topology hoặc inventory.view cho bộ vị trí kho tối thiểu; không đòi cả hai. |
| environment, telemetry/environment, history/{address} | environment.view; chỉ số đo, rack được gán và nhãn vị trí của số đo. |
| operation, telemetry/operation, breakdown telemetry, faults, Serial diagnostics, pending commands | ipc.view; whitelist kỹ thuật và lọc device/rack. Ghi vẫn cần permission thao tác riêng. |
| operator/simulation-state | ipc.view cho dữ liệu cùng gate cabinet.control hiện có của endpoint. |
| device/snapshot, system/health | Từng nhóm trường theo quyền; không trả raw auth/snapshot/outbox/runtime messages. Tổng outbox chỉ cho phiên có cả ipc.view và inventory.view, không cho một quyền đơn lẻ. |
| dashboard/summary | Chỉ summary được cấp; tính tồn/topology trong scope, lọc rack trước chọn environment latest. |
| summary legacy | Không trả aggregate trộn quyền không chứng minh được scope; UI hiện dùng dashboard summary. |
| GET/chẩn đoán chưa có mapping | Từ chối; không mặc định trả payload đầy đủ. HEAD cũng phải qua gate đọc. |
| Ghi ngoài operator hoặc legacy GET phát lệnh | Giữ chặn master/write/legacy route hiện có. |

Projection kho: id/code/name/index của cabinet/rack, liên kết shelf/bin, capacity, sản phẩm/quantity.
Không có displacement, target position, sensor/raw fault context, command history hoặc auth record.
inventory_ready/availability_status/inventory_blocked chiếu lại điều kiện khả dụng của InventoryWorkspace,
bao gồm truthiness JSON object rỗng; không đổi predicate vận hành. Trạng thái khả dụng vị trí này có căn cứ
từ projection kho Server hiện có, không phải quyền xem telemetry thô.

Environment-only UI lấy nhãn cabinet/rack gắn với reading thay vì gọi topology không được phép.
Faults page dùng quyền đọc kỹ thuật; acknowledge vẫn cần cabinet.control và address được gán.
FaultService.overview(addresses=…) lọc trước count/pagination; các lời gọi nội bộ không truyền scope giữ nguyên.

Legacy inventory_transactions không có device/location column. HTTP chỉ trả dòng có reference_no nối được
với journal thiết bị hiện hữu. Dòng không chứng minh được scope bị ẩn, không sửa/xóa hay thêm schema.

## File thay đổi trong đợt này

- Server/inventory/views.py: id cộng thêm trong session, giữ các consumer/field cũ.
- ipc_core/operator_client.py: phân biệt Server từ chối với mất kết nối.
- ipc_core/operator_identity.py (mới): cookie/client riêng và quyền theo scope.
- ipc_core/operator_api.py: login/verify/logout, kiểm tra sau lock, gate đọc và scope acknowledgement.
- ipc_core/auth_service.py: context quyền Server và deny đã biết trong RAM; signed grant vẫn từ snapshot.
- ipc_core/operator_projection.py (mới): whitelist quyền/đối tượng/trường/aggregate.
- ipc_core/api.py: gate/projection HTTP, bootstrap tối thiểu, fault query scope.
- ipc_core/app/api/telemetry.py, dashboard.py: lọc số đo trước limit/latest/summary.
- ipc_core/fault_service.py: scope tùy chọn cho truy vấn HTTP trước count/pagination.
- IPC frontend api/client.ts, roleAccess.ts, pages/InventoryWorkspace.tsx, Environment.tsx, Breakdown.tsx,
  components/MaintenanceNotice.tsx, SimulationFaultMonitor.tsx: consumer và gate tương ứng, diagnostics không giữ credentials.
- Test mới: test_operator_online.py, test_operator_projection.py, Server/inventory/test_operator_session.py,
  run_operator_server_checks.py; cập nhật fixture test_operator_rbac.py, test_fault_occurrences.py,
  ipcsim_inventory_workflow_browser.cjs; thêm ipc_client_security_checks.cjs cho diagnostics không chứa credentials.
- Helper read_edge nhận operator session qua header hiện có; test_process_integration được cập nhật consumer
  này. Bộ test process có PostgreSQL/MQTT là opt-in, không được chạy trong đợt này.

Không đưa authStore.ts, edge-viewer, Maintenance cũ hoặc model users legacy vào luồng mới, không xóa chúng.
Đường sử dụng thực tế đã ghi ở báo cáo rà soát trước. Không quy toàn bộ git diff có sẵn thành thay đổi đợt này.

## Giới hạn và hạng mục cần quyết định riêng

1. **IPC không thể biết ngay thay đổi quyền trên Server khi hoàn toàn mất kết nối.** Signed grant chưa có TTL
   riêng; giữ hành vi offline và hạn phiên 8 giờ hiện hữu, không thêm thời hạn tùy ý.
2. Cookie/deny/quyền online RAM mất sau restart. Offline sau restart dùng snapshot lưu sẵn; một quyền/từ chối
   HTTP chưa được snapshot ghi nhận không thể được giữ bền vững mà không thêm persistence/chính sách.
3. auth.version là checksum, không phải thứ tự chung với HTTP session. Không có revision quyền trong
   /api/session để so với MQTT. Không để snapshot ghi đè context HTTP đã xác minh, nhưng chưa thể chứng minh
   thứ tự tuyệt đối HTTP/snapshot đến trễ trong chế độ offline. Không tự thêm field/giao thức phiên bản mới.
4. inventory.move mới cấp nhưng thiếu signed grant phải chờ sync; không bỏ barrier hoặc tự ký grant.
5. Role tùy biến có cabinet.control nhưng thiếu ipc.view không được cấp telemetry/history thô chỉ vì có quyền
   điều khiển. UI có thể khóa vì thiếu phản hồi; cần chốt bộ field feedback tối thiểu cho trường hợp này.
6. Quy tắc tiếp quản/STOP/hoàn tất sau thu hồi nêu trên cần quyết định riêng; không tự dừng/hủy tác vụ.
7. Chưa kiểm chứng qua Server/broker/IPC/ESP32 thật, chưa restart/triển khai backend đang vận hành.

## Kiểm chứng

Chỉ dùng mock, schema SQLite in-memory và TemporaryDirectory; không dùng database triển khai hoặc COM/MQTT thật.
run_operator_server_checks.py tạo model tables trong SQLite :memory: rồi chạy unittest;
không gọi lệnh migrate hoặc thực thi migration files.

| Kiểm tra | Kết quả |
|---|---|
| pytest: operator_online, operator_projection, operator_rbac, edge, fault_occurrences, esp32_adapter, esp32_commands, esp32_workflow | 167 passed; sau sửa projection cuối, chạy lại 47 kiểm tra online/projection và đều đạt. |
| `.venv/Scripts/python.exe tests/run_operator_server_checks.py` | 49 tests OK: session id/grants/active, roles/accounts, offline login và journal/replay cho IPC/IPCSIM. |
| `npm.cmd run build --prefix IPCSIM/frontend` | TypeScript + Vite PASS; còn cảnh báo chunk lớn. |
| `node tests/local_roles_browser.cjs` | PASS menu/route, không gọi API thật. |
| `node tests/ipc_session_browser.cjs` | PASS cache giả, lỗi xác minh, đổi tài khoản/tab, phiên bị thu hồi. |
| `node tests/esp32_ui_browser.cjs` | PASS layout, OPEN đúng API/payload và hoàn tất từ phản hồi mock; ẩn nút thiếu quyền. |
| `node tests/ipc_session_checks.cjs` | PASS quyền RAM, dữ liệu sai kiểu, không suy diễn role, cách ly phiên. |
| `node tests/ipc_client_security_checks.cjs` | PASS diagnostics không giữ credentials; phân biệt permission denial với session invalidation. |
| `ipcsim_inventory_workflow_browser.cjs` với TEST_PYTHON=.venv/Scripts/python.exe và PYTHONPATH=root | PASS PICK/PUT, nhấp lặp, Keep Open, đổi tủ, refresh, phục hồi đóng tủ, exactly-once. Harness dùng journal SQLite tạm và Simulation trong process. |
| Cùng browser test với IPC_STOCK_ONLY=1 | PASS PICK/PUT trên dữ liệu vị trí/availability tối thiểu; không yêu cầu telemetry/fault history hay cabinet.view/ipc.view. |

Kịch bản browser dài ban đầu timeout vì thông báo chỉ đọc “Operation complete” phủ popup kho.
Đã sửa fixture để xác nhận thông báo hoàn tất trước khi thao tác popup tiếp theo; không sửa logic điều khiển.

Các test replay hiện có đã kiểm tra mất ACK, gửi lại cùng transaction ID, restart, conflict và không
thực thi lại lệnh vật lý; không xóa dữ liệu pending khi Server từ chối đối soát. Kết quả fixture không chứng minh
độ trễ mạng thật hoặc thu hồi tức thời offline. Các giới hạn về thứ tự HTTP/MQTT, persistence RAM,
feedback cho role hẹp và quyết định an toàn ở trên vẫn được giữ rõ.

## Bằng chứng từ lượt rà soát trước triển khai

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
vận hành thiết bị thật từ kết quả fixture. Tại lượt rà soát ban đầu, các hạng mục A/B/C chưa được triển khai;
trạng thái hiện tại xem các mục phía trên.
