# Rà soát ngôn ngữ toàn dự án

Ngày kiểm tra: 16/10/2026. Ngôn ngữ hỗ trợ: tiếng Việt và tiếng Anh.

## Nguyên nhân và cách sửa

- Hai frontend đã có cơ chế i18n, nhưng nhiều nhãn JSX, thuộc tính hỗ trợ truy cập, bảng, tooltip, popup và chuỗi ghép vẫn viết trực tiếp. Một số màn hình tự giữ từ điển riêng. Đã đưa nội dung hệ thống vào danh mục dùng chung; giữ cơ chế React đăng ký thay đổi ngôn ngữ.
- Nhãn enum, lỗi validation và thông báo API chưa được ánh xạ đầy đủ. Bổ sung ánh xạ từ mã ổn định; không đổi mã database, quyền, hợp đồng API hoặc MQTT. Lỗi không nhận diện có thông báo dự phòng đã dịch và mã lỗi nếu có, thay vì đưa nguyên thông báo tiếng Anh lên giao diện.
- Một số lỗi/thông báo được dịch ngay khi nhận rồi lưu vào state, nên đổi ngôn ngữ không cập nhật nội dung đang mở. Giữ lỗi gốc hoặc thông báo hệ thống nhận diện được và dịch khi render.
- Ngày giờ/số dùng locale cố định hoặc locale của máy. Đã dùng formatter theo ngôn ngữ cho phần trình bày, giữ dữ liệu đầu vào và múi giờ nghiệp vụ Asia/Ho_Chi_Minh của giao diện. Không đổi TIME_ZONE UTC của backend, giá trị form số hoặc payload.
- Lựa chọn trước đây chỉ ở localStorage từng origin. Giữ khóa `smartInventory.language`, bổ sung cookie `django_language` cho các ứng dụng cùng hostname và Django Admin; tab khác cổng nhận lựa chọn mới khi lấy lại focus. Khác hostname, ví dụ `localhost` và `127.0.0.1`, vẫn là hai phạm vi lưu độc lập.
- Simulation desktop và prototype lưu trữ cũ chưa dùng tài nguyên dịch chung. Đã bổ sung adapter theo công nghệ hiện có: Qt/QSettings/QLocale và JavaScript/Chart.js. Django Admin dùng LocaleMiddleware, tài nguyên Django chuẩn cùng bản dịch bổ sung; API giữ thông báo ổn định để frontend ánh xạ.

Tên hàng, danh mục, thiết bị, người dùng, ghi chú và dữ liệu tự do không đưa qua hàm dịch. Kiểm tra trình duyệt dùng tên cố ý trùng từ hệ thống (`Dashboard`, `Active`) để kiểm tra việc bảo toàn dữ liệu.

## Phạm vi đã rà soát

| Ứng dụng | Màn hình/thành phần |
|---|---|
| Server React | Đăng nhập; điều hướng/menu theo vai trò; dashboard; danh mục, hàng hóa và tồn kho; nhóm tủ/IPC/rack/vị trí; nhập/xuất và điều chuyển; vận hành/bảo trì; môi trường, biểu đồ và ngưỡng; cảnh báo; giao dịch và nhật ký; tài khoản; vai trò/quyền; cài đặt |
| IPC và IPCSIM, dùng chung frontend | Đăng nhập người vận hành; dashboard; danh sách và chi tiết tủ; hàng hóa/vị trí; quy trình nhập/xuất; giao dịch; môi trường; vận hành rack; lỗi thiết bị/bảo trì; hệ thống; popup lỗi và tiếp tục mô phỏng |
| Thành phần chung | Bảng, lọc, phân trang, chip trạng thái/quyền, loading/empty/error, xác nhận, lỗi validation, placeholder, tooltip, aria-label, nhãn biểu đồ, thông báo bất đồng bộ và thời gian/số |
| Django Admin | Đăng nhập; chọn ngôn ngữ; danh sách các model đăng ký; nhãn model/trường; bộ lọc/enum; trường chỉ đọc; quyền Django; lịch JavaScript; bản dịch hỗ trợ truy cập/theme còn thiếu trong tài nguyên Django |
| Simulation PyQt6 | Cửa sổ và 22 nhóm thiết bị; chọn ngôn ngữ; điều khiển, cổng COM, lỗi, trạng thái, tooltip; chỉ số, biểu đồ và canvas; nhãn chuyển động |
| Prototype cũ | Template Flask; nhãn tĩnh, thẻ cảm biến tải bất đồng bộ; trạng thái/lỗi; Chart.js; ngày giờ/số và lựa chọn ngôn ngữ |

Các trang chuyển tiếp như Maintenance/PutWorkflow/PickWorkflow tiếp tục dùng thành phần nghiệp vụ hiện có. Việc rà soát không thêm hành động vận hành hoặc thay đổi điều kiện cấp quyền.

## File thay đổi cho phần ngôn ngữ

Danh sách này phân biệt với những thay đổi RBAC/cấu hình đã có sẵn trong workspace trước lượt sửa ngôn ngữ.

- Tài nguyên và cơ chế chung: `Server/frontend/src/locales/core.js`, `core.d.ts`, `system.json`; `Server/frontend/src/i18n.jsx`; `IPCSIM/frontend/src/i18n.tsx`.
- Server UI: `Server/frontend/src/{main,ui,Navigation,DeviceViews,EnvironmentViews,Inventory,CatalogManagement,OperationsDashboard,StockWizard,RecordViews,RackCommands,RoleManagement}.jsx`.
- Edge UI: `IPCSIM/frontend/src/App.tsx`, `utils/date.ts`; `components/Layout/{Header,Layout,Sidebar}.tsx`; `components/{DeviceFaultDetails,MaintenanceNotice,OperationModal,OperatorLogin,RackOperationPanel,SimulationFaultDialog,SimulationResumeDialog}.tsx`; `pages/{Breakdown,CabinetDetail,Cabinets,Dashboard,DeviceCabinets,Environment,Inventory,InventoryWorkspace,Operation,System,Transactions}.tsx`.
- Django: `Server/ui_locale.py`, `Server/settings.py`, `Server/urls.py`, `Server/inventory/admin.py`, `Server/inventory/templatetags/{__init__,ui_locale}.py`; `Server/templates/admin/{base_site,language_selector,filter,change_list_results}.html`, `includes/fieldset.html`, `DJANGO-LICENSE.txt`; `Server/locale/vi/LC_MESSAGES/django.{po,mo}`; `tools/compile_admin_locale.py`; `deploy/Dockerfile.server`.
- Desktop: `Simulation/{i18n,main,simulation_scroll,dashboard_widgets}.py`.
- Prototype: `legacy/physical_prototype/ui/app.py`, `templates/index.html`.
- Kiểm tra: `tools/{audit-i18n,check-i18n}.cjs`, `tools/test-i18n.mjs`; `tests/{project_i18n_browser,language_sync_browser,prototype_i18n_browser,server_roles_browser,server_rbac_browser}.cjs`; `tests/{test_simulation_gui,test_simulation_i18n}.py`; `Server/inventory/test_ui_locale.py`; tài liệu này.

## Kết quả kiểm tra thực tế

| Lệnh/kiểm tra | Kết quả |
|---|---|
| `node tools/check-i18n.cjs` | Đạt: 1.898 khóa song ngữ; placeholder tương ứng; quét AST chuỗi JSX/thuộc tính và lời gọi dịch của cả hai frontend |
| `node tools/test-i18n.mjs` | Đạt: 42 kiểm tra về lưu lựa chọn, fallback, mã/lỗi, validation, số/ngày giờ và bảo toàn payload |
| `npm.cmd run build` tại hai thư mục frontend | Đạt; Edge có cảnh báo bundle lớn hơn 500 kB, không lỗi TypeScript/build |
| `node tests/project_i18n_browser.cjs` | Đạt: 188 lượt màn hình/ngôn ngữ trên Admin, Operator, Storekeeper; Việt → Anh → Việt, điều hướng, tải lại, dữ liệu bất đồng bộ, popup, validation, đăng nhập sai/đúng, môi trường trống/lỗi; không phát hiện khóa thô/undefined hoặc lỗi runtime trong ma trận |
| `node tests/language_sync_browser.cjs` | Đạt: cookie thắng localStorage cũ ở cổng khác cùng hostname; đồng bộ khi focus và giữ lựa chọn sau reload |
| `node tests/server_roles_browser.cjs` | Đạt: chi tiết, tạo, bỏ chip, hủy xác nhận, cảnh báo form thay đổi, sai/đúng mật khẩu khi sửa, validation và popup màn hình nhỏ |
| `node tests/server_rbac_browser.cjs` và `node tests/local_roles_browser.cjs` | Đạt: menu/route ba vai trò, môi trường/cảnh báo chung, chặn trang không được cấp quyền, đổi vai trò phiên đang mở, điều hướng chỉ đọc tại thiết bị |
| `node tests/prototype_i18n_browser.cjs` | Đạt: template song ngữ, dữ liệu bất đồng bộ, Chart.js locale/nhãn, ngày giờ/số, lưu lựa chọn, dữ liệu trống/lỗi |
| `pytest tests/test_simulation_gui.py tests/test_simulation_i18n.py -q` | Đạt: 17 kiểm tra GUI và i18n; đổi ngôn ngữ không khởi động worker; giữ lựa chọn COM và giá trị lỗi/chỉ số |
| `SERVER_TEST_SQLITE=1 ... Server/manage.py test Server.inventory --noinput` | 117 kiểm tra: 112 đạt, 5 bỏ qua theo cấu hình; gồm 7 kiểm tra locale mới cho Admin/API, giữ dữ liệu người dùng, CSRF và RBAC |
| `makemigrations --check --dry-run` | Không có thay đổi model cần migration |
| `git diff --check` | Đạt; Git thông báo quy tắc LF/CRLF của workspace |
| Docker build và khởi chạy server/worker/web | Đạt; Django `check` không có lỗi; HTTP `/` và `/admin/login/` trả 200; Admin trả `Content-Language` tương ứng cookie vi/en |

Frontend Server triển khai tại `http://localhost:8080` dùng bundle `index-8c3pWnsB.js`, trùng bản local đã kiểm tra. Frontend dùng chung IPC/IPCSIM đã build thành `index-BSm3T8O4.js`. Có thể tải lại bằng Ctrl+F5. Simulation desktop cần đóng/mở lại ứng dụng để nạp mã Python mới.

## Giới hạn kiểm chứng

- Ma trận trình duyệt dùng API fixture để tái hiện ổn định các trạng thái và vai trò, không đăng nhập tài khoản thật hoặc vận hành thiết bị thật. Backend chạy bộ kiểm tra tự động riêng; không tạo/sửa dữ liệu nghiệp vụ thật để kiểm thử.
- Bộ backend toàn phần ở lượt này dùng SQLite; các kiểm tra tích hợp phụ thuộc dịch vụ ngoài có thể được skip. Không coi đó là kết quả tích hợp PostgreSQL/MQTT/hardware.
- Desktop được kiểm tra bằng Qt headless. Không gửi lệnh serial/MQTT; chưa xác nhận hiển thị trực tiếp trên phần cứng.
- Prototype đã lưu trữ được kiểm tra bằng template và trình duyệt với Chart.js/API stub. Môi trường Python hiện tại thiếu Flask nên chưa chạy dịch vụ Flask cũ hoặc kết nối serial thật.
- Kiểm tra tĩnh không chứng minh mọi tổ hợp dữ liệu tương lai đều có bản dịch. Mã hệ thống/lỗi mới cần bổ sung danh mục; fallback có dịch và giữ mã để chẩn đoán. Nội dung người dùng nhập có thể chứa bất kỳ ngôn ngữ nào và được giữ nguyên.
