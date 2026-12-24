# Sequence diagram nghiệp vụ Server

Sao chép toàn bộ nội dung trong từng code block vào vùng soạn thảo của sequencediagram.org.

Phạm vi: đọc `server_architecture_overview.md`, đối chiếu mã nguồn hiện tại trong working tree ngày 02/11/2026 (kể cả thay đổi chưa commit). Các đường dẫn/dòng bên dưới tính tại thời điểm đọc. Không dùng dữ liệu tài khoản thật.

| Mã | Sơ đồ | Phạm vi |
|---|---|---|
| 1 | Đăng nhập và kiểm tra quyền | Session và API có bảo vệ |
| 2 | Thêm/sửa sản phẩm | Catalog dùng chung, tạo revision đồng bộ |
| 3 | Nhập/xuất qua IPC | PUT/PICK, xác nhận kết quả rồi cập nhật tồn |
| 4 | Ghi nhận nhập/xuất trực tiếp | API giao dịch tồn kho không điều khiển thiết bị |
| 5 | Mở rack | OPEN trên IPCSIM và tự ghi nhận hoàn tất |
| 6 | Môi trường và cảnh báo | Telemetry, projection, alarm và HTTP tra cứu |
| 7 | Đồng bộ Server xuống IPC | Snapshot/delta và ACK revision |
| 8 | Đối soát offline | Replay giao dịch, chống trùng, ACK kết quả |

## Quy ước và kiểm tra cú pháp

`Server` gộp API, kiểm tra quyền và service nghiệp vụ. Ở chiều nhận MQTT, đây là xử lý nội bộ được MQTT Worker gọi trong process worker, không phải một HTTP request sang web process. `PostgreSQL / Outbox` gộp dữ liệu và hàng đợi bền. UI chỉ gọi HTTP; các mũi tên MQTT luôn qua Worker và Broker. Đường đi dài được giữ khi cần phân biệt xác nhận nghiệp vụ với truyền bản tin.

Đã đối chiếu các cấu trúc `title`, `actor`, `participant`, alias, mũi tên, self-message và `alt/else/end` với [hướng dẫn chính thức](https://sequencediagram.org/sequenceinstructions.html). Dùng dạng khai báo được hướng dẫn minh họa: `participant "Tên hiển thị" as S`. Đã rà soát tĩnh từng block; **chưa kiểm thử render trên website** vì phiên làm việc không có công cụ render/browser tương tác tương ứng. Không dùng Mermaid hoặc PlantUML.

ACK MQTT/PUBACK chỉ xác nhận vận chuyển. `ack.received` là Server đã xử lý/nhận bản tin up; `events.command_result` phản ánh trạng thái lệnh; `ack.command` xác nhận IPC nhận finalize; `ack.applied` xác nhận áp dụng revision; `ack.transaction` trả kết quả đối soát. Không loại ACK nào tự thay thế xác nhận nhập/xuất của người dùng.

## 1. Đăng nhập và kiểm tra quyền

**Mục đích:** Tạo phiên đăng nhập và kiểm tra quyền trước khi cung cấp dữ liệu nghiệp vụ.

**Điều kiện bắt đầu:** Người dùng mở UI; tài khoản được quản lý trong Django. API nghiệp vụ yêu cầu tài khoản hoạt động và role hợp lệ.

```text
title Đăng nhập và kiểm tra quyền
actor "Người dùng" as U
participant "Giao diện" as UI
participant "Server" as S
participant "PostgreSQL / Outbox" as DB

U->UI: Đăng nhập
UI->S: POST /api/session
S->DB: Xác thực tài khoản
alt Xác thực thất bại
S->DB: Ghi audit đăng nhập bị từ chối
S-->UI: HTTP 401
else Xác thực thành công
S->DB: Lưu phiên và audit đăng nhập
S-->UI: Trạng thái phiên, role và quyền
UI->S: GET /api/inventory theo miền
S->DB: Đọc tài khoản, role và quyền theo phạm vi
alt Không đủ quyền hoặc role không hợp lệ
S->DB: Ghi audit từ chối truy cập
S-->UI: HTTP 403
else Đủ quyền
S->DB: Đọc tồn kho trong miền được phép
S-->UI: Dữ liệu tồn kho
end
end
UI-->U: Hiển thị kết quả
```

Đăng nhập thành công chưa bảo đảm được gọi API nghiệp vụ: decorator kiểm tra role riêng, rồi service kiểm tra permission/source scope. Chưa đăng nhập gọi API được trả 401 trước bước kiểm tra role. Admin bao gồm ánh xạ superuser; tài khoản thường phải có đúng một group với business role được hỗ trợ. Không có bước đăng nhập MQTT trên UI.

**Căn cứ:** [routes](../Server/urls.py), dòng 6–12; [views.py](../Server/inventory/views.py), `api` dòng 15, `session` dòng 44, `inventory` dòng 201; [permissions.py](../Server/inventory/permissions.py), `account_role` dòng 48, `allowed/require/sources` dòng 83–108.

## 2. Thêm/sửa thông tin sản phẩm

**Mục đích:** Lưu catalog sản phẩm dùng chung và chuẩn bị dữ liệu đồng bộ cho các thiết bị.

**Điều kiện bắt đầu:** Có phiên hợp lệ; quyền `inventory.create` khi thêm hoặc `inventory.update` khi sửa, phạm vi `ALL`.

```text
title Thêm hoặc sửa sản phẩm
actor "Người dùng" as U
participant "Giao diện" as UI
participant "Server" as S
participant "PostgreSQL / Outbox" as DB

U->UI: Nhập hoặc sửa thông tin sản phẩm
UI->S: POST hoặc PATCH /api/goods
S->DB: Kiểm tra quyền catalog phạm vi ALL
alt Không đủ quyền
S->DB: Ghi audit từ chối
S-->UI: HTTP 403
else Đủ quyền
S->DB: Đọc sản phẩm và danh mục liên quan
S->S: Kiểm tra SKU, danh mục và ràng buộc dữ liệu
alt Dữ liệu không hợp lệ
S-->UI: HTTP 400 và lỗi dữ liệu
else Dữ liệu hợp lệ
S->DB: Lưu sản phẩm và audit
S->DB: Cập nhật snapshot/revision và Outbox sync nếu thay đổi
S-->UI: HTTP 201 khi thêm hoặc 200 khi sửa
end
end
UI-->U: Hiển thị kết quả lưu
```

`goods` chuyển xử lý ghi sang `resources(..., "items")`. Kiểm tra SKU trùng, danh mục inactive khi chọn mới, kiểu `is_active` và validation model được thực hiện trước lưu. Dữ liệu catalog và Outbox được ghi trong cùng transaction; phản hồi lưu không có nghĩa IPC đã đồng bộ. Phần truyền sync được mô tả riêng ở sơ đồ 7.

**Căn cứ:** [CatalogManagement.jsx](../Server/frontend/src/CatalogManagement.jsx), gọi API `goods` dòng 247; [console.py](../Server/inventory/console.py), nhánh `goods` dòng 356–397; [views.py](../Server/inventory/views.py), `RESOURCES/resources` dòng 117–197; [models.py](../Server/inventory/models.py), `Item` dòng 102; [services.py](../Server/inventory/services.py), `refresh` dòng 84.

## 3. Nhập/xuất hàng qua IPC

**Mục đích:** Mở rack để nhập hoặc xuất hàng và ghi nhận tồn kho chính thức sau xác nhận của người vận hành. Gộp PUT/PICK vì cùng cấu trúc xử lý.

**Điều kiện bắt đầu:** Quyền `inventory.move` đúng miền; thiết bị online, đã ACK revision hiện tại, Serial sẵn sàng, topology hợp lệ và không có operation chưa giải quyết. Ví dụ dưới dùng IPCSIM, có bước duyệt cục bộ trước thực thi.

```text
title Nhập hoặc xuất hàng qua IPCSIM
participant "Giao diện Server" as UI
participant "Server" as S
participant "PostgreSQL / Outbox" as DB
participant "MQTT Worker" as W
participant "MQTT Broker" as B
participant "IPCSIM" as E

UI->S: POST /api/operations với PUT hoặc PICK
S->DB: Kiểm tra quyền, thiết bị, khóa yêu cầu và tồn/sức chứa
S->DB: Tạo operation queued, audit và command.execute
S-->UI: HTTP 201, mã operation; chưa đổi tồn
W->DB: Đọc Outbox command.execute
W->B: Publish command.execute
B->E: Chuyển lệnh mở rack và thông tin hàng
E->E: Chờ người vận hành tại IPCSIM duyệt lệnh
E->B: events.command_result theo tiến trình
B->W: Chuyển kết quả lệnh
W->S: Xử lý awaiting_approval, sent và kết quả thực thi
S->DB: Lưu trạng thái operation và sự kiện
UI->S: GET /api/operations để lấy trạng thái
S-->UI: Trạng thái lệnh và execution_state
E->B: Người vận hành kiểm hàng tại edge; events.operation_confirm
B->W: Chuyển kết quả hàng hóa kèm grant
W->S: confirm_from_edge kiểm tra tài khoản, quyền, thiết bị
alt Xác nhận thành công và tồn/sức chứa còn hợp lệ
S->DB: Cập nhật tồn, Ledger, InventoryTransaction, confirmed và audit
else Xác nhận không thành công
S->DB: Ghi failed và audit; giữ nguyên tồn
end
S->DB: Ghi command.finalize; refresh dữ liệu đồng bộ
UI->S: GET /api/operations thấy kết quả đã chốt
W->DB: Đọc command.finalize
W->B: Publish command.finalize
B->E: Chuyển kết quả nghiệp vụ chính thức
E->B: ack.command cho finalize
B->W: Chuyển ACK finalize
W->DB: Đánh dấu finalize đã được xác nhận
```

Sơ đồ dài hơn mức gợi ý để giữ đủ hai chiều MQTT và thời điểm commit tồn. Mũi tên kết quả tiến trình đại diện nhiều bản tin: IPCSIM báo `awaiting_approval` trước Serial; khi người dùng tại edge duyệt mới thực thi, rồi báo tiến trình/kết quả. Đây không phải người dùng Server xác nhận tồn. Server phản hồi `ack.received` qua Outbox cho các bản tin tiến trình; lượt ACK này được lược khỏi sơ đồ.

PUT cộng số lượng và tạo `INBOUND` với vị trí đích; PICK trừ số lượng và tạo `OUTBOUND` với vị trí nguồn. Lệnh vật lý của cả hai là `OPEN`. Kiểm tra tồn/sức chứa diễn ra lúc tạo và lúc xác nhận; lỗi validation khi confirm trả lỗi và rollback, không đi tiếp finalize như nhánh xác nhận hợp lệ ở trên. Khóa yêu cầu giống nhau và nội dung giống nhau trả operation cũ; đổi nội dung với cùng khóa bị từ chối.

**Giới hạn kiểm tra thực tế:** UI StockWizard chỉ theo dõi; việc xác nhận diễn ra tại IPC khi `execution_state=completed`. `confirm_from_edge` cũng bắt buộc `execution_state=completed`. API confirm của Server chỉ dùng khi IPC không xác nhận được; `confirm_operation` mà API gọi không bắt buộc `execution_state=completed`; nó kiểm tra state `sent/uncertain/expired`, cấm xác nhận thành công khi expired, yêu cầu ghi chú và kiểm tra tồn. Vì vậy không được khẳng định API tự bảo đảm hoàn tất vật lý chỉ từ điều kiện của UI.

Lỗi thiết bị (`fault`) không tự trừ/cộng tồn. Lệnh chưa chạy bị edge từ chối với `not_executed` có thể tự failed; các trường hợp timeout có quy tắc riêng và không thay đổi tồn. Sau xác nhận, tùy lựa chọn UI có thể gọi `/close`: đây là CLOSE riêng, có thể phải chờ ACK revision mới; đóng rack thất bại không rollback giao dịch hàng đã xác nhận. IPC thật dùng cùng bước duyệt và xác nhận, và còn bị chặn bởi `HARDWARE_ENABLED`.

**Căn cứ:** [views.py](../Server/inventory/views.py), `operations/confirm/close_cabinet` dòng 212–269; [services.py](../Server/inventory/services.py), `command_payload` dòng 299, `create_operation` dòng 315, `confirm_operation` dòng 383, `close_after_operation` dòng 429, `expire_operations` dòng 266; [mqtt.py](../Server/inventory/mqtt.py), xử lý result dòng 92–139, dispatch dòng 178; [StockWizard.jsx](../Server/frontend/src/StockWizard.jsx), polling dòng 105, điều kiện ready dòng 239, tạo lệnh dòng 319, confirm/close dòng 342–376; [runtime.py](../ipc_core/runtime.py), `needs_approval/hold_command` dòng 167–188, `decide_approval` dòng 228, finalize dòng 319; [models.py](../Server/inventory/models.py), `Operation/Ledger` dòng 129–153.

## 4. Ghi nhận nhập/xuất trực tiếp trên Server

**Mục đích:** Ghi nhận một chuyển động hàng đã được người dùng xác nhận bằng ghi chú, qua API giao dịch tồn kho. Đây là đường nghiệp vụ khác với PUT/PICK điều khiển rack.

**Điều kiện bắt đầu:** Phiên và quyền `inventory.move` đúng miền; thông tin sản phẩm, vị trí, số lượng, ghi chú và khóa yêu cầu hợp lệ.

```text
title Ghi nhận nhập hoặc xuất trực tiếp
actor "Người dùng" as U
participant "Giao diện" as UI
participant "Server" as S
participant "PostgreSQL / Outbox" as DB

U->UI: Xác nhận ghi nhận hàng đã di chuyển và ghi chú
UI->S: POST /api/inventory-transactions
S->DB: Kiểm tra quyền, sản phẩm, vị trí và khóa yêu cầu
alt Giao dịch giống hệt đã tồn tại
S-->UI: HTTP 201 với mã giao dịch cũ
else Giao dịch mới
S->DB: Kiểm tra operation chờ, tồn kho và sức chứa
alt Dữ liệu không hợp lệ hoặc không đủ tồn
S-->UI: HTTP 400; không commit thay đổi
else Hợp lệ
S->DB: Cập nhật Stock và tạo InventoryTransaction, audit
S->DB: Refresh snapshot/revision và ghi Outbox sync
S-->UI: HTTP 201 với mã giao dịch
end
end
UI-->U: Hiển thị kết quả
```

INBOUND dùng vị trí đích và cộng tồn; OUTBOUND dùng vị trí nguồn và trừ tồn. API không tạo `command.execute`, không chờ thiết bị hoàn tất, không tạo Ledger như đường operation; nó cập nhật tồn ngay trong transaction khi yêu cầu hợp lệ. Khóa trùng nhưng khác nội dung bị từ chối. Khi tăng tồn, vị trí reserved hoặc vượt capacity bị chặn. Đồng bộ dữ liệu sau đó đi theo sơ đồ 7.

**Căn cứ:** [urls.py](../Server/urls.py), dòng 17–19; [console.py](../Server/inventory/console.py), `inventory-transactions` dòng 428–442; [stock.py](../Server/inventory/stock.py), `transact` dòng 13 đến cuối file; [main.jsx](../Server/frontend/src/main.jsx), gọi POST dòng 866; [models.py](../Server/inventory/models.py), `InventoryTransaction` dòng 249.

## 5. Điều khiển thiết bị: mở rack IPCSIM

**Mục đích:** Gửi OPEN và ghi nhận hoàn tất từ phản hồi thực thi của thiết bị, không có giao dịch hàng hóa.

**Điều kiện bắt đầu:** Quyền `cabinet.control` trong SIMULATION; thiết bị online, đồng bộ, Serial/group sẵn sàng, không có operation đang chờ.

```text
title Mở rack IPCSIM
participant "Giao diện" as UI
participant "Server" as S
participant "PostgreSQL / Outbox" as DB
participant "MQTT Worker" as W
participant "MQTT Broker" as B
participant "IPCSIM" as E

UI->S: POST /api/racks/{id}/commands với OPEN
S->DB: Kiểm tra quyền và trạng thái; tạo operation, command.execute
S-->UI: HTTP 201, trạng thái queued
W->DB: Đọc Outbox
W->B: Publish command.execute
B->E: Chuyển lệnh OPEN
E->B: events.command_result: sent và tiến trình/kết quả
B->W: Chuyển phản hồi thực thi
W->S: Đối chiếu operation, địa chỉ và action
alt Thiết bị báo completed hợp lệ
S->DB: Tự confirmed, lưu audit và command.finalize
else Thiết bị báo fault
S->DB: Lưu execution_state fault; chờ xử lý
end
UI->S: GET /api/operations
S-->UI: Trạng thái thực thi và kết quả
```

`sent` chỉ cho biết lệnh đã được chuyển xuống Serial; không phải rack đã mở xong. Với OPEN/CLOSE/VENTILATE/LIGHT, `complete_command` tự confirmed khi state `sent` và execution `completed`; không thay đổi tồn. Finalize tiếp tục được Worker gửi qua Broker tới edge và nhận `ack.command` theo tuyến cuối sơ đồ 3. Nếu chỉ có telemetry Serial, Server suy ra hoàn tất thận trọng sau trạng thái moving và endpoint/vị trí phù hợp; không dùng snapshot idle ban đầu làm bằng chứng hoàn tất. Fault không tự được ghi thành thành công.

**Căn cứ:** [console.py](../Server/inventory/console.py), nhánh `commands` dòng 278–302; [services.py](../Server/inventory/services.py), `complete_command` dòng 240, `create_operation` dòng 315; [mqtt.py](../Server/inventory/mqtt.py), command result dòng 92–139, suy diễn telemetry dòng 149–168; [RackCommands.jsx](../Server/frontend/src/RackCommands.jsx), HTTP lấy trạng thái dòng 20, gửi lệnh dòng 70–80; [runtime.py](../ipc_core/runtime.py), nhánh command.execute dòng 339 và báo kết quả dòng 458–487.

## 6. Nhận dữ liệu môi trường và xử lý cảnh báo

**Mục đích:** Lưu mẫu môi trường, cập nhật trạng thái rack và phát sinh/kết thúc cảnh báo theo dữ liệu mới.

**Điều kiện bắt đầu:** IPC/IPCSIM đã đăng ký, enabled, gửi telemetry hợp lệ cho rack được gán.

```text
title Nhận môi trường và xử lý cảnh báo
participant "IPC / IPCSIM" as E
participant "MQTT Broker" as B
participant "MQTT Worker" as W
participant "Server" as S
participant "PostgreSQL / Outbox" as DB
participant "Giao diện" as UI

E->B: telemetry.sample hoặc events.serial
B->W: Chuyển bản tin môi trường
W->S: Kiểm tra bản tin, thiết bị, rack và chống trùng
S->DB: Lưu sự kiện và mẫu EnvironmentStatus
S->DB: Cập nhật RackStatus nếu mẫu không cũ hơn hiện tại
alt Trường đo vượt ngưỡng cảnh báo
S->DB: Tạo Alarm nếu chưa có cảnh báo đang hoạt động
else Trường đo trở về ngưỡng bình thường
S->DB: Kết thúc Alarm tương ứng đang hoạt động
end
S->DB: Lưu Receipt và Outbox ack.received
W->DB: Đọc ACK từ Outbox
W->B: Publish ack.received
B->E: Xác nhận Server đã nhận bản tin
UI->S: GET /api/environment và /api/alarms
S->DB: Kiểm tra phạm vi quyền và đọc dữ liệu
S-->UI: Mẫu môi trường và cảnh báo được phép xem
```

Nhánh alarm chỉ áp dụng cho các field có mặt trong mẫu mới hợp lệ; field vắng không làm clear alarm. Mẫu cũ vẫn có thể được lưu lịch sử nhưng không thay projection hoặc đánh giá lại alarm. Mẫu đã nhận trùng không được ingest lại, nhưng được ACK lại.

Rule hiện tại gồm smoke và ba fault cơ khí (critical khi > 0), temperature/humidity (warning khi vượt mức cấu hình, mặc định 35/80; tắt khi thấp hơn 2 °C, 5% RH). `gas`, `gas_alert`, `weight` được lưu nhưng không có rule tạo Alarm riêng trong `ingest`. Giao diện có API acknowledge alarm; thao tác này chỉ ghi người/thời điểm xác nhận đã xem và audit, không tự clear cảnh báo hay gửi lệnh thiết bị. Không có thông báo đẩy UI hoặc vòng scheduler đánh giá ngưỡng riêng được chứng minh trong luồng này.

**Căn cứ:** [mqtt.py](../Server/inventory/mqtt.py), `receive` dòng 16, kiểm tra Receipt dòng 49, telemetry dòng 140–175; [monitoring.py](../Server/inventory/monitoring.py), `ingest` dòng 30 đến cuối file; [console.py](../Server/inventory/console.py), `environment/alarms` dòng 307–355; [models.py](../Server/inventory/models.py), `RackStatus/EnvironmentStatus/Alarm` dòng 219–246.

## 7. Đồng bộ dữ liệu Server xuống IPC

**Mục đích:** Đưa dữ liệu được phép dùng tại edge xuống IPC/IPCSIM và ghi nhận revision đã áp dụng.

**Điều kiện bắt đầu:** Một thay đổi catalog/topology/quyền/tồn gọi `refresh`; hoặc edge yêu cầu đồng bộ. Edge đã handshake và không còn giao dịch offline chặn việc nhận master data.

```text
title Đồng bộ dữ liệu và revision xuống IPC
participant "Server" as S
participant "PostgreSQL / Outbox" as DB
participant "MQTT Worker" as W
participant "MQTT Broker" as B
participant "IPC / IPCSIM" as E

S->DB: Đọc dữ liệu đồng bộ theo thiết bị
S->S: So sánh snapshot và dựng revision mới nếu có thay đổi
S->DB: Lưu snapshot/revision và Outbox sync.full hoặc sync.delta
W->DB: Đọc các bản tin sync đang chờ
W->B: Publish dữ liệu, revision và digest
B->E: Chuyển sync.full hoặc sync.delta
E->E: Kiểm tra và áp dụng dữ liệu/revision
alt Áp dụng thành công
E->B: ack.applied kèm revision và bản tin liên quan
B->W: Chuyển ACK đồng bộ
W->S: Kiểm tra ACK khớp dataset và revision đã gửi
S->DB: Cập nhật acknowledged_revision, last_sync và Outbox
else Không áp dụng được hoặc thiếu revision
E->B: sync.request hoặc sync.error
B->W: Chuyển yêu cầu đồng bộ lại
W->S: Xử lý revision và khả năng replay delta
S->DB: Xếp lại delta liên tục hoặc tạo sync.full
end
```

`records_for` gồm catalog dùng chung, topology/stock theo assignment, cấu hình thiết bị, quyền offline và lịch sử giới hạn. Không trình bày thông tin xác thực trong sơ đồ. Full snapshot chia batch tối đa 200 records; delta có base revision và deleted keys. Không thay đổi snapshot thì `refresh` thường không tăng revision; đồng bộ full cưỡng bức là ngoại lệ.

Với `sync.request` offline protocol 1: nếu revision bằng nhau, Server trả `status.reconciled`; nếu có chuỗi delta hợp lệ và đạt minimum revision thì phát lại, nếu không thì full. `sync.error` dẫn tới full. ACK applied phải khớp bản tin sync; publish thành công chưa cập nhật acknowledged revision. Chỉ sau online và revision đã ACK mới được tạo lệnh mới. Edge trì hoãn master sync khi còn giao dịch vật lý chưa đối soát, tránh snapshot ghi đè baseline cục bộ.

**Căn cứ:** [services.py](../Server/inventory/services.py), `records_for` dòng 30, `full_snapshot` dòng 75, `refresh` dòng 84, chặn command chưa sync dòng 341; [mqtt.py](../Server/inventory/mqtt.py), `ack.applied` dòng 36–48, sync request/error dòng 67–91, worker dòng 178; [store.py](../ipc_core/store.py), `ack` dòng 87, `apply` dòng 128; [runtime.py](../ipc_core/runtime.py), nhận sync dòng 307–318; [sync_service.py](../ipc_core/sync_service.py), `accept_master` dòng 85; [mqtt_worker.py](../Server/inventory/management/commands/mqtt_worker.py), `Command.handle` dòng 7.

## 8. Đối soát giao dịch offline khi IPC kết nối lại

**Mục đích:** Áp dụng giao dịch PUT/PICK đã hoàn tất vật lý tại edge vào sổ tồn Server, chống ghi nhận hai lần và trả kết quả bền.

**Điều kiện bắt đầu:** Kết nối MQTT phục hồi; edge đã trao đổi `status.hello/status.ready` đúng nonce và có giao dịch local COMPLETED chưa SYNCED. Edge gửi theo thứ tự journal trước khi kéo master data.

```text
title Đối soát giao dịch offline
participant "IPC / IPCSIM" as E
participant "MQTT Broker" as B
participant "MQTT Worker" as W
participant "Server" as S
participant "PostgreSQL / Outbox" as DB

E->B: events.transaction với mã giao dịch và bằng chứng
B->W: Chuyển giao dịch offline
W->S: Kiểm tra envelope và gọi đối soát
S->DB: Tìm hoặc tạo PhysicalTransaction; đối chiếu thiết bị và digest
alt Giao dịch cùng nội dung đã APPLIED
S->DB: Đọc revision đã áp dụng; không đổi tồn lần nữa
else Giao dịch chưa APPLIED
S->S: Kiểm tra quyền offline, quyền hiện tại, thời gian và bằng chứng
S->DB: Kiểm tra vị trí, sản phẩm, tồn và sức chứa
alt Hợp lệ
S->DB: Cập nhật tồn, Operation, Ledger, InventoryTransaction và audit
S->DB: Refresh revision; lưu APPLIED và applied_revision
else Không hợp lệ hoặc xung đột tồn
S->DB: Lưu CONFLICT và lý do; rollback thay đổi tồn
end
end
S->DB: Ghi Outbox ack.transaction với kết quả và revision
W->DB: Đọc ACK giao dịch
W->B: Publish ack.transaction
B->E: Chuyển APPLIED hoặc CONFLICT
E->E: Kiểm tra digest; ghi SYNCED khi APPLIED, FAILED nếu lỗi
```

Server kiểm tra signed grant gắn đúng thiết bị/người dùng và quyền `inventory.move`, đồng thời kiểm tra quyền hiện tại của tài khoản. Bằng chứng phải là endpoint đứng yên: đã CLOSE về vị trí 0 hoặc chủ động `kept_open` tại vị trí > 0, không có ba fault cơ khí. Số lượng phải nguyên dương; timestamp có timezone và completed không trước created. Không tự thêm kiểm tra thời hạn grant hoặc so sánh baseline revision mà code replay không thực hiện.

Idempotency đối soát dựa vào transaction ID và digest toàn payload, không chỉ MQTT message ID. Cùng ID nhưng khác thiết bị/digest gây lỗi collision: không nhận ACK APPLIED cũ; worker có thể trả `ack.rejected` cho envelope hợp lệ. CONFLICT được lưu bền và có thể thử lại cùng giao dịch sau khi xử lý baseline; APPLIED trả lại revision cũ mà không cập nhật tồn lần nữa. ACK bị mất có thể được tái tạo/gửi lại. Edge chỉ SYNCED khi ACK có digest khớp và revision hợp lệ; sau khi journal được giải quyết mới kéo dữ liệu master.

**Căn cứ:** [mqtt.py](../Server/inventory/mqtt.py), `events.transaction` dòng 28–34, nhánh reject dòng 195–209; [offline.py](../Server/inventory/offline.py), `auth_records` dòng 15, `replay` dòng 34 đến cuối file; [services.py](../Server/inventory/services.py), ACK bền trong `queue` dòng 10–22; [models.py](../Server/inventory/models.py), `PhysicalTransaction` dòng 276; [sync_service.py](../ipc_core/sync_service.py), handshake dòng 23–35, `next_message` dòng 37–62, `acknowledge` dòng 64, `accept_master` dòng 85; [runtime.py](../ipc_core/runtime.py), nhận ACK dòng 286.

## Đối chiếu tài liệu kiến trúc và giới hạn bằng chứng

- Tuyến HTTP, Outbox, Worker, Broker và edge phù hợp tài liệu kiến trúc. Khi Server nhận MQTT, xử lý service nằm trong worker; không có đường Server gọi Serial/Simulation trực tiếp.
- Phần 5.2 của tài liệu kiến trúc diễn đạt chung rằng người dùng xác nhận kết quả. Code hiện tại phân biệt: PUT/PICK vẫn cần confirm nghiệp vụ; OPEN/CLOSE/VENTILATE/LIGHT có đường tự confirmed khi completed. API confirm cũng có điều kiện yếu hơn UI về bằng chứng hoàn tất như ghi ở sơ đồ 3.
- Tài liệu kiến trúc chưa nêu riêng đường `stock.transact` cập nhật tồn trực tiếp; sơ đồ 4 bổ sung theo code. Không thể khẳng định mọi INBOUND/OUTBOUND trong hệ thống đều chờ kết quả MQTT.
- Không có bằng chứng rule gas/gas_alert trong monitoring hiện tại dù trường được thu nhận; không thêm sơ đồ cảnh báo gas tự động. Không thêm gửi email/SMS, WebSocket hay UI subscribe MQTT.
- Chưa kiểm chứng triển khai production, broker/IPC/phần cứng thật hoặc render website trong lần đọc này. Sơ đồ phản ánh nhánh code có thật, không xác nhận hạ tầng đang chạy hay lệnh đã thực thi ngoài thực tế.
