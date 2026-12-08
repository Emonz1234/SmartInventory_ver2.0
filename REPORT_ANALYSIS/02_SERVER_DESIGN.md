# Thiết kế Server

React/Vite gọi Django API dùng cùng origin trong triển khai Nginx. Django ORM lưu PostgreSQL trong Compose, settings hỗ trợ SQLite theo cấu hình. Worker `mqtt_worker` độc lập tiến trình web, thực hiện consume MQTT, publish Outbox và expire/reconcile Operation. Mosquitto là broker. Xem [compose](../deploy/compose.yaml), [kiến trúc có sẵn](../docs/server_architecture_overview.md#4-sơ-đồ-tổng-quan-mermaid), [schema DBML](DIAGRAMS/server.dbml).

## Dữ liệu

| Bảng model (tiền tố inventory_) | Vai trò và ràng buộc nổi bật |
|---|---|
| Device, Cabinet, Rack, Shelf, Bin | PK chuỗi Device, các cấp còn lại PK số. FK Device nullable; UNIQUE domain/code, device/cabinet_index, cabinet/address, cabinet/rack_index, rack/code và shelf/code. CHECK chỉ số gán theo loại, rack_index 1–6. |
| Category, Item, Stock | Mã Category/Item UNIQUE. Barcode qua index thường và UNIQUE có điều kiện khi khác rỗng. Stock UNIQUE item/bin, quantity ≥ 0. Bin capacity dương giới hạn tổng, 0 được hiểu là không giới hạn ở service. |
| Operation, Ledger, InventoryTransaction | Operation UUID, request_key UNIQUE, có user yêu cầu/xác nhận, state và execution_state. Ledger one-to-one với Operation. InventoryTransaction có from/to Bin tùy loại, FK borrow tự tham chiếu, Operation nullable one-to-one, request_key UNIQUE, CHECK loại nguồn, số lượng và hình dạng from/to. |
| Outbox, Receipt, RuntimeEvent | Outbox UUID và JSON envelope theo Device. Receipt UNIQUE device/message_id. RuntimeEvent giữ payload sự kiện. |
| PhysicalTransaction | PK transaction_id UUID; evidence, digest, trạng thái đối soát và revision đã áp dụng. |
| RoleDefinition, RolePermission, auth_*, django_session | RoleDefinition one-to-one Group, builtin_name UNIQUE nullable. RolePermission UNIQUE role/permission/scope. User/Group/Permission và session từ Django. |
| RackStatus, EnvironmentStatus, Alarm | RackStatus one-to-one Rack; EnvironmentStatus theo rack/device có index created_at. Alarm UNIQUE có điều kiện một active trên rack/code, có người/thời điểm acknowledge. |
| AuditLog, LegacyImport, SystemSetting | Audit actor nullable và before/after JSON; kho import dedupe theo digest; cấu hình số theo key. |

Revision nằm trên Device. Lệnh được mô hình bằng Operation và envelope Outbox. Xem đầy đủ cột, nullability, khóa và index trong DBML. `0001_initial` tạo nền; `0002` chuyển sang chỉ số cục bộ; `0003` bổ sung giới hạn gán; `0004` thêm Category active; `0005` chuẩn hóa RBAC; `0006` RoleDefinition; `0007–0008` thêm nhóm và lỗi Simulation. [Model](../Server/inventory/models.py), [migrations](../Server/inventory/migrations/).

## Chức năng và thời điểm commit

| Chức năng | Đầu vào → kiểm tra → kết quả hoặc ngoại lệ |
|---|---|
| Phiên và quyền | Session API nhận thông tin đăng nhập, xác thực Django và cấp phiên; hành động sau đó kiểm tra permission/scope. Console quản trị người dùng/role có phân ranh tài khoản và quyền. Phiên hết hiệu lực, sai quyền hoặc sai source bị từ chối. Xem `views.session`, `permissions.allowed/require`, `accounts.py`, `roles.py`. |
| Thiết bị/cấu trúc | Device ID, cấu hình Cabinet/Rack/Shelf/Bin và assignment; kiểm tra loại thiết bị, chỉ số, địa chỉ và trạng thái đang vận hành; gán xong refresh snapshot thiết bị liên quan. |
| Danh mục | Tạo/sửa Item, Category và vị trí qua resource/console. Ràng buộc code/barcode, FK và scope bảo vệ dữ liệu; thay đổi có thể tạo revision mới. |
| Ghi nhận kho trực tiếp | `stock.transact`: INBOUND, OUTBOUND, MOVE, BORROW, RETURN, ADJUST; yêu cầu request_key, note, item active, đúng from/to, cùng source; RETURN kiểm tra phần còn nợ; kiểm tra số lượng, reserved, capacity, Operation đang mở. Stock, InventoryTransaction, AuditLog, snapshot/Outbox cùng transaction. |
| Điều khiển từ Server | `services.create_operation`: kiểm tra quyền, device online, cùng revision ACK, Serial, HARDWARE_ENABLED, rack thuộc thiết bị, khả dụng Simulation và một Operation chưa giải quyết trên mỗi Device. Tạo Operation và command.execute cùng transaction. Khi request_key đã có, trả kết quả cũ nếu dữ liệu trùng. |
| Xác nhận nhập/xuất | `services.confirm_operation`: trạng thái sent/uncertain/expired, note bắt buộc, cấm xác nhận thành công khi expired. PUT/PICK/ADJUST kiểm tra lại số lượng/sức chứa; ghi Stock, Ledger, InventoryTransaction, AuditLog, finalize và refresh. Close là hành động riêng ở `close_after_operation`. |
| Telemetry và cảnh báo | `mqtt.receive` gọi lớp chiếu trạng thái/monitoring, lấy rack theo Device và địa chỉ. RackStatus là giá trị hiện thời; EnvironmentStatus và RuntimeEvent lưu lịch sử; Alarm có vòng đời active/cleared và acknowledge riêng. |

Khóa chính của service là Device → Operation/Bin/Stock theo từng luồng; khóa các Device theo PK ở các writer tổng quát. Mức bảo vệ chạy thật phụ thuộc backend DB: PostgreSQL có khóa dòng, SQLite có cơ chế khóa file khác. Capacity tổng bin là bất biến logic, nằm ở các service nên cần đối chiếu tất cả writer. `complete_command` dùng cho hoàn tất lệnh điều khiển; với nghiệp vụ cần xác nhận, endpoint hoặc ACK không tự ghi sổ. Phân tích lỗ hổng nhất quán ở [phản biện](11_TECHNICAL_REVIEW.md).

Nguồn: [routes](../Server/urls.py), [services](../Server/inventory/services.py#L219), [stock](../Server/inventory/stock.py#L12), [monitoring](../Server/inventory/monitoring.py), [sơ đồ nghiệp vụ sẵn có](../docs/server_business_sequence_diagrams.md).
