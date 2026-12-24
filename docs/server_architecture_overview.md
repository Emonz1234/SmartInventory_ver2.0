# SERVER SOFTWARE STACK — rà soát kiến trúc hiện có

> Phạm vi: mã nguồn `Server/`, các module `ipc_core/` được Server import trực tiếp, và cấu hình triển khai trong `deploy/`. Tài liệu này chỉ mô tả những gì có bằng chứng trong repository; không đưa secret, password, token hay dữ liệu tài khoản thật vào tài liệu.

## 1. Tóm tắt kiến trúc đã xác minh

Server là một Django application chạy qua WSGI/Gunicorn, cung cấp REST-like JSON API và trang Django Admin. Giao diện vận hành là một React/Vite single-page application được build thành static assets; Nginx phục vụ assets và reverse-proxy `/api/` cùng `/admin/` tới Django.

Business data, session, RBAC, topology kho/tủ/rack, operation, ledger, telemetry, alarm, audit và durable MQTT outbox đều nằm trong PostgreSQL. Không có cache ứng dụng riêng được xác minh. `staticfiles` được chia sẻ bằng Docker volume; log ứng dụng hiện ghi ra stdout/stderr qua logging của Python/Docker.

MQTT không chạy trong Django request process. `Server.inventory.management.commands.mqtt_worker` khởi tạo worker riêng, dùng Paho MQTT, subscribe dữ liệu từ edge và publish các bản tin đã được ghi bền vào outbox. Mosquitto là broker trung gian; Server không kết nối trực tiếp tới Serial, ESP32 hay Simulation. Các kết nối tới IPC/IPCSIM thực tế đi theo tuyến:

```text
Server API ─┐
            ├─ PostgreSQL/outbox ─ Server MQTT worker ─ MQTT/TLS ─ Mosquitto ─ MQTT/TLS ─ IPC hoặc IPCSIM
Server UI ──┘
```

`IPC` và `IPCSIM` là các edge system bên ngoài ranh giới Server. Chúng nhận command/snapshot qua MQTT và gửi heartbeat, ACK, telemetry, event và offline transaction về MQTT. `Simulation` và phần cứng chỉ đứng sau edge, không phải dependency trực tiếp của Server.

Các thành phần được phân loại trong tài liệu:

- **Đang sử dụng:** được import từ entry point/runtime hoặc được compose khởi động.
- **Chỉ có cấu hình/triển khai:** tồn tại trong compose, Dockerfile hoặc settings nhưng chưa chứng minh có dữ liệu runtime cụ thể.
- **Chưa xác minh:** có module/khả năng trong repository nhưng không có bằng chứng đủ để kết luận nó là một thành phần Server đang chạy.

## 2. Bảng thành phần

| ID | Nhóm/lớp | Thành phần | Công nghệ thực tế | Trách nhiệm chính | File/module chứng minh | Trạng thái |
|---|---|---|---|---|---|---|
| P1 | Presentation | Server Console | React 18 + Vite, JavaScript/JSX | Dashboard, thiết bị/tủ/rack, kho, thao tác, môi trường, alarm, fault/maintenance, tài khoản và role; gọi `/api/*` bằng `fetch` | [`Server/frontend/src/main.jsx`](../Server/frontend/src/main.jsx), [`Server/frontend/src/`](../Server/frontend/src/) | Đang sử dụng |
| P2 | Presentation/deployment | Web gateway/static host | Nginx Alpine | Phục vụ React build; proxy `/api/` và `/admin/` tới Django; phục vụ `/static/` | [`deploy/Dockerfile.web`](../deploy/Dockerfile.web), [`deploy/nginx.conf`](../deploy/nginx.conf) | Đang sử dụng khi deploy Compose |
| A1 | Application/API | Django API + Admin | Django, WSGI, Gunicorn | Routing, JSON endpoints, session login/logout, CRUD catalog/topology, operations, overview, audit | [`Server/urls.py`](../Server/urls.py), [`Server/inventory/views.py`](../Server/inventory/views.py), [`Server/inventory/console.py`](../Server/inventory/console.py), [`Server/wsgi.py`](../Server/wsgi.py) | Đang sử dụng |
| A2 | Application/API | Authentication & RBAC | Django auth/session + role/scope trong app | Xác thực session, role Admin/Operator/Storekeeper, permission theo REAL/SIMULATION/ALL, audit access denied | [`Server/inventory/permissions.py`](../Server/inventory/permissions.py), [`Server/inventory/views.py`](../Server/inventory/views.py), [`Server/settings.py`](../Server/settings.py) | Đang sử dụng |
| B1 | Business services | Inventory/catalog/topology | Django service functions + ORM transaction | Item/category, stock, cabinet/rack/shelf/bin, assignment device, validate topology, inventory overview/history | [`Server/inventory/services.py`](../Server/inventory/services.py), [`Server/inventory/stock.py`](../Server/inventory/stock.py), [`Server/inventory/location.py`](../Server/inventory/location.py), [`Server/inventory/overview.py`](../Server/inventory/overview.py) | Đang sử dụng |
| B2 | Business services | Operation & command orchestration | Django ORM transactions + `ipc_core.protocol` envelope | Tạo PUT/PICK/ADJUST/OPEN/CLOSE/VENTILATE/LIGHT, kiểm tra online/sync/permission, idempotency, chờ xác nhận, ledger và finalize | [`Server/inventory/services.py`](../Server/inventory/services.py), [`Server/inventory/console.py`](../Server/inventory/console.py) | Đang sử dụng |
| B3 | Business services | Telemetry, environment & alarms | MQTT payload projection + Django ORM | Lưu environment samples, rack status, cập nhật alarm theo ngưỡng và fault fields, acknowledge/clear qua API | [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py), [`Server/inventory/monitoring.py`](../Server/inventory/monitoring.py), [`Server/inventory/models.py`](../Server/inventory/models.py) | Đang sử dụng |
| B4 | Business services | Offline reconciliation & edge grants | Django signing/checksum + ORM | Tạo auth snapshot/grant theo device; replay physical transaction idempotent; kiểm tra evidence, stock conflict và revision | [`Server/inventory/offline.py`](../Server/inventory/offline.py), [`Server/inventory/services.py`](../Server/inventory/services.py) | Đang sử dụng |
| D1 | Data storage | PostgreSQL relational store | PostgreSQL 16, Django ORM/migrations | Lưu business state, auth/session, topology, stock, operation, event, alarm, audit, outbox và sync revision | [`Server/settings.py`](../Server/settings.py), [`deploy/compose.yaml`](../deploy/compose.yaml), [`Server/inventory/models.py`](../Server/inventory/models.py) | Đang sử dụng khi deploy; SQLite chỉ là override test |
| D2 | Data storage | Durable message/event records | PostgreSQL JSONB-like Django `JSONField` và bảng Outbox/Receipt/RuntimeEvent/PhysicalTransaction | Outbox command/sync/ack/status; deduplicate receipt; lưu event, transaction offline và ACK/revision | [`Server/inventory/models.py`](../Server/inventory/models.py), [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py) | Đang sử dụng |
| D3 | Data storage | Static files & logs | Docker named volume; Python `StreamHandler` | Static assets build-time được share tới Nginx; log ra command/stdout handler; không thấy file upload business | [`Server/settings.py`](../Server/settings.py), [`deploy/compose.yaml`](../deploy/compose.yaml), [`deploy/nginx.conf`](../deploy/nginx.conf) | Đang sử dụng/được cấu hình |
| BG1 | Background services | MQTT worker | Python management command, Paho MQTT, thread loop | Subscribe `inventory/v1/+/up/+`; nhận/validate/injest message; publish outbox tới `inventory/v1/<device>/down/<channel>`; retry/reconnect/expiry | [`Server/inventory/management/commands/mqtt_worker.py`](../Server/inventory/management/commands/mqtt_worker.py), [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py) | Đang sử dụng; process/container riêng |
| X1 | External system | MQTT broker | Eclipse Mosquitto 2, TLS, ACL, persistence | Chuyển bản tin giữa worker Server và edge; không phải business service của Django | [`deploy/compose.yaml`](../deploy/compose.yaml), [`deploy/mosquitto.conf`](../deploy/mosquitto.conf), [`deploy/acl`](../deploy/acl) | Đang sử dụng khi deploy |
| X2 | External system | IPC / IPCSIM edge | FastAPI + shared `ipc_core`; IPC có Serial hardware, IPCSIM có virtual/simulation path | Nhận command/snapshot; gửi heartbeat, ACK, telemetry, command result, transaction offline; thực thi phần cứng hoặc simulation phía edge | [`IPC/main.py`](../IPC/main.py), [`IPCSIM/main.py`](../IPCSIM/main.py), [`ipc_core/runtime.py`](../ipc_core/runtime.py), [`docs/VAN_HANH.md`](VAN_HANH.md) | Được Server tích hợp thực tế qua MQTT |
| X3 | External system | Hardware / Simulation phía edge | ESP32 Serial hoặc `Simulation` virtual serial | Thiết bị vật lý/simulator tạo trạng thái và evidence sau khi edge nhận lệnh | [`ipc_core/app/serial/`](../ipc_core/app/serial/), [`Simulation/`](../Simulation/), [`docs/VAN_HANH.md`](VAN_HANH.md) | Không kết nối trực tiếp tới Server |

### Ghi chú về phạm vi module

`ipc_core.protocol` là phần dùng chung mà Server import để tạo/giải mã/validate envelope và topic; nó không biến Server thành FastAPI/Serial service. Các module SQLite/SQLAlchemy, Serial listener và FastAPI trong `ipc_core` thuộc runtime edge; chỉ phần protocol và các adapter được Server gọi trong các đường tích hợp liên quan mới được tính vào stack Server.

Không tìm thấy bằng chứng Server đang dùng Redis, Celery, một queue server riêng, WebSocket, GraphQL, REST client trực tiếp tới IPC, hoặc dịch vụ AI/model/tool bên ngoài. Dashboard/overview là projection và API response, không có service báo cáo độc lập được xác minh.

## 3. Bảng mối quan hệ

| Nguồn | Đích | Giao thức/cơ chế | Dữ liệu/mục đích | Chiều trao đổi | Đồng bộ? | File/module chứng minh |
|---|---|---|---|---|---|---|
| Browser/React Console | Nginx | HTTP(S) | Static JS/CSS/HTML; SPA fallback | Nginx trả asset | Đồng bộ theo request | [`deploy/nginx.conf`](../deploy/nginx.conf), [`Server/frontend/src/main.jsx`](../Server/frontend/src/main.jsx) |
| Nginx | Django API/Admin | HTTP reverse proxy | `/api/*`, `/admin/*`, session cookie/CSRF | Request → Django, response ← Django; không coi là mũi tên dữ liệu hai chiều độc lập | Đồng bộ | [`deploy/nginx.conf`](../deploy/nginx.conf) |
| React Console | Django API | HTTP JSON `fetch` | Login/session, catalog/topology, inventory, operation, dashboard, environment, alarm, audit, account/role | Request từ UI → API; JSON response từ API → UI | Đồng bộ | [`Server/frontend/src/main.jsx`](../Server/frontend/src/main.jsx), [`Server/urls.py`](../Server/urls.py) |
| Django API/views/console | RBAC/auth service | Lời gọi nội bộ + Django session/auth | `request.user`, role, permission và source scope | API gọi kiểm tra trước khi trả/ghi dữ liệu | Đồng bộ | [`Server/inventory/views.py`](../Server/inventory/views.py), [`Server/inventory/permissions.py`](../Server/inventory/permissions.py) |
| Django business services | PostgreSQL | Django ORM/SQL transaction | Stock, topology, operation, ledger, inventory transaction, audit; tạo durable outbox | Đọc/ghi hai chiều ở mức persistence, nhưng mỗi lời gọi là request/transaction cụ thể | Đồng bộ, atomic ở các service có `transaction.atomic` | [`Server/inventory/services.py`](../Server/inventory/services.py), [`Server/inventory/models.py`](../Server/inventory/models.py) |
| Django business services | PostgreSQL Outbox | ORM insert/update | `command.execute`, `command.finalize`, `command.recovery`, `sync.full/delta`, ACK/status | Service → outbox; worker đọc sau | Bất đồng bộ sau khi commit | [`Server/inventory/services.py`](../Server/inventory/services.py), [`Server/inventory/models.py`](../Server/inventory/models.py) |
| MQTT worker | Mosquitto broker | MQTT over TLS, QoS 1 | Publish outbox tới `inventory/v1/<device_id>/down/<channel>` | Server → broker | Bất đồng bộ; có retry/reconnect | [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py), [`deploy/mosquitto.conf`](../deploy/mosquitto.conf) |
| Mosquitto broker | MQTT worker | MQTT over TLS, QoS 1 | Subscribe mẫu `inventory/v1/+/up/+`: heartbeat, hello, sync request/error, ACK, telemetry, command result, serial event, transaction | Broker → Server worker | Bất đồng bộ; worker manual-ACK và dedupe | [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py), [`ipc_core/protocol.py`](../ipc_core/protocol.py) |
| Mosquitto broker | IPC / IPCSIM | MQTT over TLS | `down` command/snapshot/ACK/status từ Server; `up` event/status/telemetry từ edge | Qua broker; hai hướng ở hai loại message khác nhau | Bất đồng bộ | [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py), [`docs/VAN_HANH.md`](VAN_HANH.md) |
| Django `services.queue` | MQTT worker | PostgreSQL Outbox handoff | Envelope đã validate với device/type/channel/revision/correlation ID | Service → worker | Bất đồng bộ | [`Server/inventory/services.py`](../Server/inventory/services.py), [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py) |
| MQTT worker | `mqtt.receive`/monitoring | Lời gọi nội bộ sau khi decode/validate | Heartbeat, ACK, telemetry, command result, sync response, offline transaction | Worker → xử lý nội bộ | Đồng bộ trong callback/transaction xử lý message | [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py) |
| MQTT receive | Monitoring/alarm projection | Lời gọi nội bộ + ORM | Environment fields, rack state, smoke/gas/temp/humidity và fault flags | Message → projection | Đồng bộ trong transaction nhận message | [`Server/inventory/monitoring.py`](../Server/inventory/monitoring.py) |
| MQTT receive | Offline replay | Lời gọi nội bộ + ORM transaction | `events.transaction`: transaction ID, operation, evidence, signed grant, stock delta | Edge → Server; Server trả `ack.transaction` qua outbox | Nhận bất đồng bộ; áp dụng/replay atomic, idempotent | [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py), [`Server/inventory/offline.py`](../Server/inventory/offline.py) |
| Server API | IPC/IPCSIM | Gián tiếp qua outbox → MQTT broker | Lệnh mở/đóng/điều khiển và thao tác PUT/PICK/ADJUST; payload được Server dựng, không nhận raw routing | Server → broker → edge; edge trả result/ACK | Bất đồng bộ; API tạo operation trước, UI xác nhận kết quả sau | [`Server/inventory/services.py`](../Server/inventory/services.py), [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py) |
| IPC/IPCSIM | Server API | Không gọi trực tiếp; đi qua MQTT | Heartbeat/online lease, revision ACK, telemetry, alarm context, command result | Edge → broker → worker → DB/API projection | Bất đồng bộ | [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py), [`Server/inventory/overview.py`](../Server/inventory/overview.py) |

### MQTT topic và vai trò

- **Broker:** Mosquitto listener TLS `8883`, anonymous access bị tắt, ACL và persistence được cấu hình.
- **Server publisher:** `mqtt_worker` publish `topic(out.device_id, "down", out.channel)`, tương ứng mẫu `inventory/v1/<DEVICE_ID>/down/<channel>`.
- **Server subscriber:** `inventory/v1/+/up/+`.
- **Edge publisher:** IPC/IPCSIM publish nhóm bản tin `up`, gồm `status.hello`, `status.heartbeat`, `sync.request`, `sync.error`, `ack.*`, `events.command_result`, `telemetry.sample`, `events.serial`, `events.transaction`.
- **Edge subscriber:** mỗi edge nhận nhóm bản tin `down` dành cho device ID của nó.

Vì vậy không vẽ mũi tên trực tiếp `Server → IPC` hoặc `Server → Simulation`; mũi tên phải đi qua **MQTT worker → Mosquitto → IPC/IPCSIM**. Simulation và hardware nằm sau IPC/IPCSIM.

## 4. Sơ đồ tổng quan Mermaid

Sơ đồ dưới đây ưu tiên các khối logic chính, đồng thời thể hiện ranh giới process/container. Các module Django không được coi là microservice độc lập.

```mermaid
flowchart LR
  subgraph EXT[External Systems]
    BROKER["Mosquitto MQTT broker\nTLS 8883 · ACL · persistence"]
    EDGE["IPC / IPCSIM edge\nFastAPI + shared ipc_core"]
    ACT["Hardware / Simulation\nSerial hoặc virtual serial"]
    EDGE -->|Serial / virtual serial| ACT
  end

  subgraph SERVER["SERVER SOFTWARE STACK"]
    subgraph PRES["PRESENTATION & ACCESS"]
      UI["Server Console\nReact 18 + Vite"]
      WEB["Nginx\nstatic host + reverse proxy"]
      API["Django API & Admin\nWSGI / Gunicorn"]
      RBAC["Session authentication\nRBAC + source scope"]
      UI -->|HTTP JSON / session| WEB
      WEB -->|/api, /admin| API
      API --> RBAC
    end

    subgraph BIZ["BUSINESS SERVICES"]
      INV["Inventory & topology\nitems · stock · cabinet/rack/bin"]
      OPS["Operations & command orchestration\nPUT/PICK/ADJUST · OPEN/CLOSE · recovery"]
      MON["Telemetry, environment & alarms"]
      OFF["Offline reconciliation & edge grants"]
      API --> INV
      API --> OPS
      API --> MON
      API --> OFF
      INV --> OPS
    end

    subgraph DATA["DATA STORAGE"]
      DB[("PostgreSQL 16\nDjango relational data")]
      OUT["Durable records\nOutbox · Receipt · RuntimeEvent\nPhysicalTransaction · AuditLog"]
      STATIC["Static files / logs\nvolume + stdout"]
      DB --- OUT
    end

    subgraph BG["BACKGROUND SERVICES"]
      WORKER["MQTT worker\nPaho · management command"]
    end

    INV -->|ORM / SQL transaction| DB
    OPS -->|ORM / SQL transaction| DB
    MON -->|telemetry, status, alarms| DB
    OFF -->|replay / revision| DB
    OPS -->|queue command/sync| OUT
    OFF -->|auth snapshot / sync| OUT
    WORKER -->|read pending outbox| OUT
    WORKER -->|publish down / subscribe up| BROKER
    API --> STATIC
    WEB --> STATIC
  end

  BROKER <-->|MQTT/TLS\ncommands · sync · status · telemetry · ACK| EDGE
```

## 5. Các luồng chính đã tìm thấy

### 5.1 Đăng nhập và phân quyền

1. React gọi `GET/POST/DELETE /api/session`.
2. Django dùng `authenticate`, `login`, `logout` và session cookie; middleware xử lý session/CSRF.
3. API decorator yêu cầu user đã authenticated và phải có đúng một business role hợp lệ.
4. `permissions.allowed/require` kiểm tra permission và source scope `REAL`, `SIMULATION` hoặc `ALL`; các request bị từ chối được ghi `AuditLog`.
5. Khi cần cấp quyền offline cho edge, Server đưa auth records/grant đã ký vào snapshot đồng bộ theo device. Đây là đường đồng bộ edge, không phải Server dùng tài khoản MQTT làm operator.

### 5.2 Xuất/nhập hàng và lệnh thiết bị

1. UI gửi operation với `device_id`, rack, kind, item/bin/quantity và `request_key`.
2. Django kiểm tra role/scope, device online, revision đã acknowledge, Serial availability, topology, capacity và idempotency.
3. Server tạo `Operation`, ghi `AuditLog`, rồi enqueue `command.execute` vào PostgreSQL Outbox.
4. MQTT worker publish command qua broker tới đúng IPC/IPCSIM. Edge có thể giữ lệnh để operator xác nhận trước khi tới Serial.
5. Edge gửi command result/telemetry/ACK về `up`; worker cập nhật execution state và lưu `RuntimeEvent`.
6. Người vận hành xác nhận kết quả hàng hóa tại IPC (`events.operation_confirm`); API confirm của Server dành cho trường hợp IPC không xác nhận được. Khi thành công, Server cập nhật `Stock`, tạo `Ledger`/`InventoryTransaction`, rồi enqueue `command.finalize`. Server không cập nhật inventory chỉ vì đã publish command.

### 5.3 Nhận dữ liệu môi trường và cảnh báo

1. Edge gửi `telemetry.sample` hoặc `events.serial`.
2. Worker validate identity, device assignment và rack address, lưu event, sau đó gọi `monitoring.ingest`.
3. `ingest` cập nhật `RackStatus`; nếu có environment fields thì thêm `EnvironmentStatus` lịch sử.
4. Các giá trị smoke/fault và ngưỡng temperature/humidity tạo hoặc clear `Alarm`; projection hiện tại không clear alarm khi message thiếu field.
5. UI đọc projection qua console endpoints; không có WebSocket, nên việc refresh/polling UI nếu có là cơ chế client HTTP và không phải kênh MQTT trực tiếp.

### 5.4 Đồng bộ snapshot/revision

1. Thay đổi catalog, topology, account/role hoặc assignment gọi `refresh(device)`.
2. Server tạo `sync.full` theo batch hoặc `sync.delta` với `base_revision`, digest và dataset/device ID, lưu vào Outbox.
3. Worker publish các bản tin sync; edge gửi `ack.applied` hoặc `sync.request/error`.
4. Server cập nhật `acknowledged_revision` và `last_sync`, hoặc dựng full snapshot khi delta chain không còn phù hợp.
5. Server chỉ cho tạo command khi device online và revision đã synchronized.

### 5.5 Offline transaction reconciliation

Edge có thể gửi `events.transaction` sau khi thực hiện physical inventory operation offline. Server kiểm tra device scope, signed grant, timestamp, close/endpoint evidence, fault state, stock capacity và idempotent transaction ID; sau đó áp dụng stock + ledger + transaction trong một transaction DB, ghi `PhysicalTransaction`, rồi trả `ack.transaction` qua Outbox. Conflict được lưu bền để retry/đối soát, không âm thầm bỏ qua.

## 6. Điểm chưa đủ bằng chứng hoặc cần ghi chú khi vẽ

- `Server/frontend/` có source React và `Server/frontend/dist/` có build hiện tại, nhưng không thể kết luận build artifact đang được phục vụ ngoài Docker build; Compose sẽ build lại từ source bằng [`deploy/Dockerfile.web`](../deploy/Dockerfile.web).
- `HARDWARE_ENABLED` và các biến kết nối MQTT/PostgreSQL là cấu hình runtime. Repository chứng minh code path và Compose wiring, nhưng không chứng minh môi trường triển khai hiện tại đã bật hardware thật hay đang dùng IPCSIM.
- Không có bằng chứng về một cache riêng. `snapshot`, `Outbox`, `RuntimeEvent` và broker persistence là dữ liệu/queue bền, không nên vẽ thành Redis cache.
- Không có bằng chứng về queue ngoài MQTT và PostgreSQL Outbox; không vẽ Celery/RabbitMQ/Kafka.
- `Server/inventory/monitoring.py` có quy tắc alarm và `SystemSetting`, nhưng không thấy một scheduler riêng để đánh giá lại alarm khi không có telemetry mới.
- Không xác minh được một module báo cáo độc lập; dashboard/history/overview hiện là API projection từ Django ORM.
- `HARDWARE_ENABLED=0` mặc định trong example và code sẽ từ chối điều khiển IPC khi chưa bật; điều này là feature gate, không phải bằng chứng hardware luôn offline.
- `ipc_core` chứa nhiều runtime edge (FastAPI, SQLite/SQLAlchemy, Serial, local sync). Chỉ protocol và đường tích hợp được đưa vào sơ đồ Server; không gộp toàn bộ `ipc_core` vào một process Server.
- Chưa xác minh end-to-end production với broker/IPC/hardware thật trong lần rà soát này; các test integration có thể dùng broker/test simulator và không thay thế bằng chứng deployment thực tế.
- Secret được tham chiếu qua environment/secrets mount (`.env`, password file, certificate path); không đưa giá trị thật vào tài liệu.

## 7. Tài liệu và bằng chứng chính

- [`Server/settings.py`](../Server/settings.py), [`Server/urls.py`](../Server/urls.py), [`Server/wsgi.py`](../Server/wsgi.py): Django runtime, database, middleware và route.
- [`Server/inventory/views.py`](../Server/inventory/views.py), [`Server/inventory/console.py`](../Server/inventory/console.py): API/application entry points.
- [`Server/inventory/services.py`](../Server/inventory/services.py), [`Server/inventory/mqtt.py`](../Server/inventory/mqtt.py), [`Server/inventory/offline.py`](../Server/inventory/offline.py), [`Server/inventory/monitoring.py`](../Server/inventory/monitoring.py): nghiệp vụ và message flow.
- [`Server/inventory/models.py`](../Server/inventory/models.py), [`docs/server_schema.sql`](server_schema.sql): persistence schema.
- [`deploy/compose.yaml`](../deploy/compose.yaml), [`deploy/Dockerfile.server`](../deploy/Dockerfile.server), [`deploy/Dockerfile.web`](../deploy/Dockerfile.web), [`deploy/nginx.conf`](../deploy/nginx.conf), [`deploy/mosquitto.conf`](../deploy/mosquitto.conf): process/container topology.
- [`docs/VAN_HANH.md`](VAN_HANH.md): topology vận hành Server → MQTT → IPC/IPCSIM → hardware/simulation.
