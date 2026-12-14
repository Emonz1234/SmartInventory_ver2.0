# MQTT, Outbox và đồng bộ

## Tuyến truyền và schema

Paho MQTT 2.1.0 trong lockfile. Client mặc định dùng MQTT 3.1.1; `CallbackAPIVersion.VERSION2` là phiên bản API callback. Envelope có `protocol_version=1`, UUID `message_id`, device_id/type, timestamp UTC có timezone, message_type, payload và metadata khi cần (`dataset_id`, `revision`, `sync_id`, `command_id`, `correlation_id`). JSON canonical sắp khóa, SHA-256 dùng cho digest nội dung; lớp tương thích unwrap envelope cũ không xác minh chữ ký ở `decode`. Topic `inventory/v1/{device_id}/{up|down}/{channel}`, kiểm khớp danh tính, chiều và tiền tố loại. [Protocol](../ipc_core/protocol.py).

| Chiều/channel | Loại và nội dung |
|---|---|
| up/status | `status.hello` nonce + revision; `status.heartbeat` lease request theo thông tin sống, Serial và trạng thái nhóm nếu có |
| down/status | `status.ready` nonce + revision; `status.lease` expires_at + revision; `status.reconciled` revision |
| up/sync | `sync.request` / `sync.error`: revision hiện có, offline_protocol, minimum_revision với flow hiện hành |
| down/sync | `sync.full`: index/count/digest/records; `sync.delta`: base_revision/digest/records/deleted |
| down/command | `command.execute`: Operation → rack_id, address, action, expires_at và details theo nghiệp vụ; `command.finalize`: state + command; `command.recovery`: điều khiển khôi phục Simulation |
| up/events | `events.command_result`: state và execution reports qua command_id; `events.serial`: sự kiện đã chuẩn hóa; `events.transaction`: journal giao dịch hoàn tất, dùng transaction_id làm message_id |
| up/telemetry | `telemetry.sample`: mẫu Serial chuẩn hóa tùy loại IPC |
| up/ack | `ack.applied`: dataset/revision và correlation; `ack.command`: xác nhận finalize |
| down/ack | `ack.received`, `ack.rejected`: correlation, lý do nếu có; `ack.transaction`: status/digest/revision/error, correlation theo ID giao dịch |

Ví dụ **payload đúng biểu thức mã nguồn**, với nonce và revision minh họa: `{"nonce":"8c69b575-cc2f-4f30-9153-779c7c6df427","revision":7}` xuất từ [SyncService.next_message](../ipc_core/sync_service.py#L36). `{"offline_protocol":1,"minimum_revision":7}` là payload request cùng hàm. Ví dụ command/sync đầy đủ và phép kiểm tra ở [fixture MQTT](../Server/inventory/test_mqtt_integration.py), [fixture edge](../tests/test_edge.py). Fixture tích hợp tạo Operation PICK 2 với `request_key="mqtt-operation"`; `command_payload` ánh xạ PUT/PICK thành OPEN. Cùng fixture dùng `{"rack_id": rack.address, "temperature": 23}` khi thử reconnect; rack của edge được chọn có địa chỉ 8, nên payload là `{"rack_id":8,"temperature":23}`. Các giá trị ví dụ không phải log thực nghiệm.

MQTT Worker Client ID lấy từ MQTT_SERVER_CLIENT_ID, mặc định inventory-server, cũng dùng persistent session. MQTT Client ID edge là DEVICE_ID, broker username theo device, session persistent và manual_ack; server subscribe `inventory/v1/+/up/+`, IPC subscribe `inventory/v1/{id}/down/+`, publish QoS 1, keepalive 20 s, không đặt retain khi publish. Edge loại retained command. Broker Mosquitto cấu hình TLS/ACL, triển khai cụ thể xem compose và env example; session và TLS là lớp vận chuyển, quyền nghiệp vụ nằm ở API/Runtime. PING MQTT khác heartbeat ứng dụng khoảng 10 s; lease 35 s, Server kiểm online 45 s theo last_seen. Hello có nonce nhằm chặn ready không tương ứng. [MQTT Server](../Server/inventory/mqtt.py#L178), [MQTT edge](../ipc_core/mqtt_client.py), [Runtime](../ipc_core/runtime.py#L526).

## Xác nhận và Outbox

1. `PUBACK` QoS 1 xác nhận broker ở tuyến publish tương ứng. Hai phía manual ACK khi consume sau xử lý theo từng loại lỗi.
2. `ack.received`, `ack.applied`, `ack.command`, `ack.transaction` xác nhận những bước ứng dụng khác nhau. Approval IPC biểu diễn qua `events.command_result` và trạng thái chờ.
3. Serial ACK xác nhận lệnh theo giao thức thiết bị; chỉ endpoint hoặc lỗi khớp lệnh mới giúp xác định kết quả chấp hành.
4. Xác nhận nghiệp vụ hoặc replay thành công là bước ghi tồn chính thức. Trường hợp trực tiếp trên Server dùng note làm chứng cứ nghiệp vụ.

`services.queue` ghi envelope vào Outbox trong transaction của create/confirm/stock hoặc các writer snapshot liên quan. Worker lọc chưa acknowledge, resend theo cutoff 5 s, ưu tiên ACK transaction, ghi attempts/sent_at trước publish để phân biệt chưa từng gửi với gửi không rõ kết quả. ACK/status và recovery có thể kết thúc khi broker xác nhận; sync và command thường cần ACK/result ứng dụng tương ứng. Không có exactly-once vật lý. Receipt chống lặp theo device/message_id, Edge chống lặp command_id và body. Journal reply/digest và transaction UUID chống áp tồn lần hai. Reconnect, PUBACK lỡ hoặc crash vẫn có thể phát lặp trên dây. [queue](../Server/inventory/services.py#L10), [worker](../Server/inventory/mqtt.py#L218), [Store](../ipc_core/store.py#L74).

## Revision

`records_for` tạo snapshot theo device, topology được phân công và domain, kèm catalog/tồn/auth và dữ liệu nghiệp vụ được chọn. `refresh` dưới khóa Device so snapshot cũ/mới, tăng revision khi cần, gửi full ở lần đầu/ép full, còn lại gửi delta theo key. Full cắt 200 records, chia batch 0-based có sync_id chung và digest toàn snapshot. IPC staging theo sync_id/index, kiểm metadata và hash, rồi thay dữ liệu, cập nhật revision, chạy projection và queue ACK trong cùng transaction. Delta đòi base=current và incoming=current+1, kiểm digest rồi upsert/delete. Bản thấp hơn thường bỏ, bản bằng revision ACK duplicate, full cùng revision có thể sửa bản đọc hỏng. Nếu gap báo lỗi/yêu cầu full; Server có thể phát lại delta nếu chuỗi revision liên tục và qua minimum_revision. Thiếu chuỗi thì full. Ví dụ IPC ở 7 nhận delta 9/base 8, không áp. Nếu Server còn delta 8/base 7 và 9/base 8, replay theo chuỗi; nếu thiếu 8, dùng full. Bản tin tách batch có thể tới lệch thứ tự, ghép theo index; lỗi khi áp projection rollback transaction. [Server](../Server/inventory/services.py#L30), [receive](../Server/inventory/mqtt.py#L67), [edge apply](../ipc_core/store.py#L128).

## Ngoại tuyến và xung đột

Quyền ký gắn device_id, user_id, permissions, version theo dữ liệu cache. Dùng `Signer`, thiếu TTL trong grant; lease MQTT là điều kiện online, có mục đích khác. User mất quyền chưa biết tại edge có thể còn hoạt động offline, Server tái kiểm quyền hiện hành khi replay. Giới hạn là phạm vi thiết bị, quyền, tồn/sức chứa và một workflow hoạt động, không thấy quota độc lập trong grant. PUT/PICK hoàn tất được lưu với evidence trong SQLite. Reconnect → hello/ready → phát journal COMPLETED theo sequence, chờ ACK digest và applied revision → pull master, dùng floor revision và chặn pull nếu có giao dịch chưa sẵn sàng. Server kiểm chữ ký/phạm vi, timestamp, endpoint, dấu hiệu lỗi, vị trí thuộc thiết bị, quyền hiện tại và tồn kho. APPLIED ghi đồng thời giao dịch, tồn, ledger và revision; CONFLICT giữ dấu vết để sửa baseline rồi thử lại cùng transaction ID. Một journal lỗi ở đầu có thể trì hoãn bản ghi sau. [Offline](../Server/inventory/offline.py#L15), [SyncService](../ipc_core/sync_service.py#L36), [journal IPC](../ipc_core/transaction_service.py#L189).
