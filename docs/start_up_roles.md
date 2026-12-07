# Khởi chạy và sử dụng hệ thống theo role

Hướng dẫn cho người mới nhận repository, dùng Windows/PowerShell và chạy các
lệnh từ **thư mục gốc `SmartInventory_ver2.0`**, trừ khi ghi khác. Tài liệu gốc
trong repository là [START_UP.md](START_UP.md), không phải `start_up.md` trên
filesystem phân biệt hoa/thường. Xem thêm [FIRST_TIME_CONFIG.md](FIRST_TIME_CONFIG.md)
và [RBAC.md](RBAC.md).

Luồng thực tế:

```text
Browser → Nginx/React (8080) → Django (8001 trong Docker) → PostgreSQL
                                 ↕ worker MQTT
                         Mosquitto (8883, TLS)
                                 ↕
                 IPCSIM (8000) → COM ảo → Simulation GUI
                 IPC    (8002) → USB Serial → ESP32
```

`SERVER_URL` là địa chỉ web/API. Đồng bộ thiết bị, tài khoản, quyền và gửi lệnh
dùng MQTT; chỉ điền `SERVER_URL` không tạo kết nối MQTT.

## 1. Điều kiện chuẩn bị

| Thành phần | Yêu cầu |
|---|---|
| Python | Khuyến nghị 3.12, 64-bit; Dockerfile Server dùng `python:3.12-slim` |
| Node.js | Node 22.12+ phù hợp lockfile Vite; Dockerfile web dùng Node 22 |
| Dependencies Python | `requirements.txt`; GUI thêm `Simulation/requirements.txt` (PyQt6) |
| Frontend | Hai lockfile tại `Server/frontend`, `IPCSIM/frontend` |
| Docker Desktop | Linux containers, Compose v2, engine đang chạy |
| Database/broker | PostgreSQL 16 và Mosquitto 2 từ `deploy/compose.yaml` |
| TLS | OpenSSL trong PATH, CA/certificate broker |
| Simulation | Driver cặp COM ảo; mỗi group kết nối dùng một cặp riêng |
| REAL | Firmware/driver USB Serial ESP32 và phần cứng đấu nối theo [ESP32_USB_SERIAL.md](ESP32_USB_SERIAL.md) |

```powershell
py -3.12 --version
node --version
npm.cmd --version
docker version
docker compose version
openssl version
```

Tạo venv trên máy này nếu chưa có venv hoạt động:

```powershell
py -3.12 -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements.txt -r Simulation/requirements.txt
npm.cmd ci --prefix Server/frontend
npm.cmd ci --prefix IPCSIM/frontend
npm.cmd run build --prefix Server/frontend
npm.cmd run build --prefix IPCSIM/frontend
```

IPC và IPCSIM cùng phục vụ `IPCSIM/frontend/dist` tại `/ui/`. Không mang venv từ
máy khác sang. Nếu venv hỏng, tạo venv mới trong một thư mục khác rồi dùng đường
dẫn Python của venv đó; không cần xóa dữ liệu ứng dụng.

Ví dụ giữ venv cũ và tạo riêng venv trong thư mục công cụ đã được Git bỏ qua:

```powershell
py -3.12 -m venv .tools/roles-venv
.tools/roles-venv/Scripts/python.exe -m pip install -r requirements.txt -r Simulation/requirements.txt
```

Khi chọn cách này, thay `.venv/Scripts/python.exe` trong các bước sau bằng
`.tools/roles-venv/Scripts/python.exe`.

## 2. Cấu hình

### 2.1 Server/broker cùng một máy

Với **cài đặt mới**, chưa có cấu hình/secrets hoặc database triển khai:

```powershell
.venv/Scripts/python.exe tools/configure_deployment.py --host localhost
.venv/Scripts/python.exe tools/create_mqtt_certificates.py --host localhost
```

Script tự tìm OpenSSL trong PATH hoặc thư mục cài Git for Windows. Nếu dùng
OpenSSL ở nơi khác, thêm `--openssl "C:/path/to/openssl.exe"`. Lỗi
`FileNotFoundError: [WinError 2]` ở bước này nghĩa là chưa tìm thấy executable
OpenSSL, không phải thiếu file Python. Không tạo lại nếu đã có certificate/key.

Công cụ sinh secret/password ngẫu nhiên và từ chối ghi đè cấu hình đã có.
Nếu đã có container/volume nhưng mất `deploy/.env` hoặc `deploy/secrets`, khôi
phục chúng từ nơi lưu cấu hình trước khi rebuild. Password mới trong `.env`
không đổi password của PostgreSQL đã có dữ liệu.

Các biến mẫu của `deploy/.env.example`:

```dotenv
BIND_ADDRESS=127.0.0.1
WEB_PORT=8080
MQTT_PUBLIC_PORT=8883
MQTT_CONFIG=mosquitto.conf
DJANGO_SECRET_KEY=<secret-duoc-sinh>
DJANGO_DEBUG=0
DJANGO_ALLOWED_HOSTS=localhost,127.0.0.1
DJANGO_CSRF_TRUSTED_ORIGINS=http://localhost:8080,http://127.0.0.1:8080
DJANGO_SECURE_COOKIES=0
POSTGRES_DB=inventory
POSTGRES_USER=inventory
POSTGRES_PASSWORD=<password-database>
POSTGRES_HOST=postgres
POSTGRES_PORT=5432
MQTT_USERNAME=inventory-server
MQTT_SERVER_CLIENT_ID=inventory-server
MQTT_HOST=127.0.0.1
MQTT_PORT=8883
MQTT_PASSWORD=<password-broker-cua-worker>
MQTT_TLS=1
MQTT_CA=/certs/ca.crt
HARDWARE_ENABLED=0
```

Không dùng nguyên các placeholder `<...>` để vận hành. Compose ghi đè worker
thành `MQTT_HOST=mqtt`, và các process Server thành `POSTGRES_HOST=postgres`.
PostgreSQL 5432/Django 8001 không publish ra Windows host; browser dùng 8080.
`HARDWARE_ENABLED=1` ở Server chỉ cần khi vận hành IPC REAL đã chuẩn bị phần cứng.

Thêm broker account cho edge cần sử dụng, nhập password tương tác:

```powershell
docker run --rm -it -v "${PWD}/deploy/secrets:/secrets" eclipse-mosquitto:2 mosquitto_passwd /secrets/passwords IPCSIM01
docker run --rm -it -v "${PWD}/deploy/secrets:/secrets" eclipse-mosquitto:2 mosquitto_passwd /secrets/passwords IPC01
```

Chỉ cần tạo account của instance sẽ chạy. Không dùng `mosquitto_passwd -c` để
thêm account vì nó ghi đè danh sách. ACL hiện có dùng device ID làm username.
Broker phải đọc được passwords, CA, server certificate/key; cách xử lý quyền
file Docker xem mục MQTT trong `FIRST_TIME_CONFIG.md`. Giữ CA private key trên
máy quản trị; edge chỉ cần CA certificate.

### 2.2 IPCSIM

Chỉ copy mẫu nếu file đích chưa tồn tại:

```powershell
if (-not (Test-Path IPCSIM/.env)) { Copy-Item IPCSIM/.env.example IPCSIM/.env }
.venv/Scripts/python.exe -c "import secrets; print(secrets.token_urlsafe(32))"
notepad IPCSIM/.env
```

Điền token vừa sinh và password account broker IPCSIM01. Ví dụ group 1 dùng
cặp COM1↔COM2, IPCSIM giữ COM2:

```dotenv
DEVICE_ID=IPCSIM01
DEVICE_TYPE=IPCSIM
DB_PATH=runtime/IPCSIM01.sqlite3
EDGE_API_HOST=127.0.0.1
EDGE_API_PORT=8000
EDGE_API_TOKEN=<token-local-rieng>
SERVER_URL=http://127.0.0.1:8080
SERIAL_PORT=COM2
SERIAL_GROUP_PORTS={}
SERIAL_BAUDRATE=9600
MQTT_HOST=localhost
MQTT_PORT=8883
MQTT_TLS=true
MQTT_CA=../deploy/secrets/ca.crt
MQTT_PASSWORD=<password-broker-IPCSIM01>
```

Đường dẫn tương đối được giải từ thư mục chứa `.env`: database ví dụ nằm tại
`IPCSIM/runtime/IPCSIM01.sqlite3`. Với nhiều group, để `SERIAL_PORT` trống và dùng:

```dotenv
SERIAL_PORT=
SERIAL_GROUP_PORTS={"1":"COM2","2":"COM4"}
```

Map edge dùng index **1–22**, không dùng database PK làm Serial address.
Mỗi group có 6 rack; address = `(cabinet_index - 1) * 6 + rack_index`.

### 2.3 IPC REAL và Simulation

IPC dùng `IPC/.env.example` → `IPC/.env`, device IPC01, type IPC, port 8002,
database `runtime/IPC01.sqlite3` tương đối từ thư mục IPC, token/password broker
riêng và cùng CA/Server URL như trên. USB port mẫu là COM5; điền port thực tế:

```powershell
if (-not (Test-Path IPC/.env)) { Copy-Item IPC/.env.example IPC/.env }
notepad IPC/.env
```

```dotenv
HARDWARE_ENABLED=true
SERIAL_ENABLED=true
SERIAL_PORT=COM5
SERIAL_GROUP_PORTS={}
SERIAL_BAUDRATE=115200
SERIAL_COMMAND_TIMEOUT=8
SERIAL_RECONNECT_INTERVAL=3
```

Giữ `HARDWARE_ENABLED=false` khi chưa có phần cứng. Adapter/firmware hiện nhận
`OPEN`, `CLOSE`, `STOP`, `STATUS`, `RESET`, `PING`. Firmware hiện chỉ điều khiển
**rack address 1**, dù topology IPC có 6 rack; rack khác trả `INVALID_RACK`.
ESP32 hiện không hỗ trợ thông gió/đèn như Simulation. Không dùng lệnh Simulation
HOME/VENTILATE/LIGHT thay cho lệnh REAL.

Simulation GUI không tự đọc `Simulation/.env.example`. Đặt process environment
trước khi mở GUI (Simulation giữ đầu COM đối diện IPCSIM):

```powershell
$env:SIMULATION_SERIAL_PORT_0='COM1'
$env:SIMULATION_SERIAL_PORT_1='COM3'
```

Biến Simulation dùng index **0–21**. GUI có 22 group; chỉ Start group đã nối
cặp COM đúng. Standalone mô phỏng tại chỗ, không chứng minh kết nối IPCSIM.

Preflight không in secrets:

```powershell
.venv/Scripts/python.exe tools/check_configuration.py --env deploy/.env
.venv/Scripts/python.exe tools/check_configuration.py --env IPCSIM/.env --network
```

Preflight network chỉ kiểm TCP/TLS. Heartbeat và revision mới chứng minh đồng bộ.

## 3. Khởi tạo database

Build code hiện tại trước khi migration, không dùng image cũ:

```powershell
docker compose --progress plain --env-file deploy/.env -f deploy/compose.yaml build server worker web migrate
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d postgres
docker compose --env-file deploy/.env -f deploy/compose.yaml exec postgres pg_isready -U inventory -d inventory
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm migrate
```

Chờ `accepting connections`; migration phải exit 0, gồm `0004_category_active`
và `0005_fixed_rbac_roles`, `0006_roledefinition`. Migration giữ tài khoản/mật khẩu/dữ liệu kho, chuẩn
hóa quyền ba role và giữ phạm vi nguồn hẹp đã có cho quyền hợp lệ.

Với repository mới, đăng ký topology và assignment mặc định:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm --no-deps server python Server/manage.py bootstrap_inventory
```

Bootstrap tạo IPC01 (1 tủ × 6 rack) và IPCSIM01 (22 tủ × 6 rack), không tạo tồn
kho hoặc tài khoản. Có thể chỉ khởi tạo Simulation bằng `bootstrap_inventory --sim-only`.
Với database hiện có, có thể kiểm tra trước bằng `bootstrap_inventory --dry-run`;
mapping xung đột sẽ bị từ chối, không tự reassign thiết bị.

Để có danh mục/vị trí mẫu phục vụ thử SIMULATION trên database development mới:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm --no-deps server python Server/manage.py bootstrap_inventory --sim-only --demo-catalog --demo-locations
```

Chạy toàn bộ dòng `docker compose ...` trên, kể cả phần trước `python`.
Chạy riêng `python Server/manage.py ...` trong PowerShell sẽ dùng Python trên
Windows, có thể thiếu `psycopg` và không truy cập được PostgreSQL nội bộ Docker.
Nếu Docker báo `password authentication failed`, khôi phục `POSTGRES_PASSWORD`
trong `deploy/.env` khớp database đã có; sinh lại `.env` không đổi password trong
volume PostgreSQL.

Mẫu tạo sản phẩm và 3 bin tại rack 1/group 1, không tạo số lượng tồn kho giả.
Nếu không dùng mẫu, Admin/Storekeeper tạo hàng hóa, shelf/bin trong console;
Operator/Admin chuẩn bị thiết bị/rack. Chờ dữ liệu mới đồng bộ trước khi nhập hàng.

Lệnh `python Server/manage.py migrate` chạy trực tiếp chỉ dùng khi đã có
`Server/.env` và một PostgreSQL có thể truy cập từ host. Nó không tự nối được
PostgreSQL nội bộ Compose. `SERVER_TEST_SQLITE=1` chỉ dành test, không đặt trong
cấu hình vận hành.

## 4. Tạo tài khoản và gán role

Tạo quản trị viên đầu tiên bằng lệnh Django, nhập username/password tương tác:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm --no-deps server python Server/manage.py createsuperuser
```

Superuser luôn là Admin. Tài khoản thường cần đúng một nhóm `Admin`, `Operator`
hoặc `Storekeeper`; `is_staff` riêng lẻ không tạo quyền Admin. Tài khoản chưa có
role, nhóm cũ Viewer/Supervisor hoặc có nhiều nhóm được giữ nhưng bị chặn API
bảo vệ đến khi Admin gán một role hợp lệ.

Sau khi web khởi chạy:

1. Đăng nhập Admin ở `http://localhost:8080`.
2. Mở **Người dùng & phân quyền → Người dùng** (English: Access → Users).
3. **Thêm người dùng**: username, mật khẩu riêng, trạng thái hoạt động và một role.
4. Tạo tài khoản cho Operator và Storekeeper. Không dùng chung tài khoản.
5. Chọn tài khoản → **Chỉnh sửa** để đổi role, password hoặc trạng thái hoạt động.
6. Đợi IPC nhận snapshot mới trước khi đăng nhập tài khoản đó ở IPC.

API tương đương cần session Admin và CSRF hợp lệ:

```text
POST  /api/users   {"username":"<ten>","password":"<mat-khau-rieng>","role":"Operator","is_active":true}
PATCH /api/users   {"id":<id-tai-khoan>,"role":"Storekeeper"}
```

Không gửi `is_superuser`, `is_staff`, `user_permissions`. API cũ
`roles: [group_id]` chỉ nhận một nhóm hợp lệ. **Vai trò và phân quyền** cho Admin
xem chi tiết, tạo vai trò thuộc nhóm Operator/Storekeeper và sửa tên/quyền với
mật khẩu của chính Admin đang đăng nhập. Không sửa vai trò Admin; không cấp
quyền vượt giới hạn nghiệp vụ. Xem [RBAC.md](RBAC.md) để biết API và migration.
Đổi role của tài khoản ở Users. Quản lý superuser qua
`http://localhost:8080/admin/` theo cơ chế Django.

## 5. Thứ tự khởi chạy

### Terminal 1: Docker/Server

Sau phần cấu hình và migration:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d postgres mqtt
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d server worker web
docker compose --env-file deploy/.env -f deploy/compose.yaml ps -a
Invoke-RestMethod http://localhost:8080/api/session
```

Postgres healthy; mqtt/server/worker/web running; migrate exited 0 là bình
thường. `/api/session` trả JSON; trước login `authenticated=false`.

### Terminal 2: IPCSIM hoặc IPC

SIMULATION:

```powershell
.venv/Scripts/python.exe IPCSIM/main.py
```

REAL, khi đã chuẩn bị ESP32/USB Serial:

```powershell
.venv/Scripts/python.exe IPC/main.py
```

Launcher đọc `.env` của instance, in URL `/ui/` và mở Uvicorn. Cần các dấu hiệu
`[MQTT] Broker connected`, `[Server] MQTT status: online`,
`[Server] Database synchronized at revision ...`. MQTT online riêng lẻ chưa
chứng minh Serial hay cơ khí hoạt động.

### Terminal 3: Simulation GUI (chỉ SIMULATION)

```powershell
$env:SIMULATION_SERIAL_PORT_0='COM1'
.venv/Scripts/python.exe Simulation/main.py
```

Chọn COM1 ở group 1 → **Start**, IPCSIM dùng COM2. Với group 2 đặt biến index 1
/ chọn COM3 và map edge sang COM4. Chờ Serial connected và snapshot group online.
IPCSIM có thể chạy trước GUI; listener sẽ thử nối lại.

## 6. Đăng nhập

| Giao diện | URL | Cách đăng nhập |
|---|---|---|
| Server | `http://localhost:8080` | Username/password tài khoản Django |
| Django Admin | `http://localhost:8080/admin/` | Admin/superuser |
| IPCSIM | `http://127.0.0.1:8000/ui/` | Token IPCSIM, rồi username/password đã sync |
| IPC | `http://127.0.0.1:8002/ui/` | Token IPC, rồi username/password đã sync |

Token local khác mật khẩu tài khoản, không dùng token edge này cho edge khác.
IPC xác thực tài khoản từ snapshot local; không gọi Server cho mỗi lần login.
Tài khoản vừa tạo có thể login Server ngay nhưng phải đợi sync mới login IPC.

Quyền mới có hiệu lực ở request Server tiếp theo. UI Server cập nhật khi focus,
sau tối đa một chu kỳ refresh 10 giây hoặc khi bị từ chối. UI IPC kiểm tra session
mỗi 5 giây; version quyền mới làm hết hạn session local sau khi snapshot đến.
IPC mất mạng vẫn dùng snapshot cuối cùng; không thể biết ngay thay đổi trên
Server. Khi replay hàng hóa, Server kiểm tra quyền hiện tại của tài khoản.

## 7. Sử dụng theo role

### Admin

- Dùng các trang hàng hóa, kỹ thuật, môi trường, tài khoản và nhật ký kiểm toán.
- Chuẩn bị registry/assignment, kiểm tra topology; tạo hàng hóa/vị trí chứa;
  tạo tài khoản và gán role tại Users.
- Thử lần lượt bằng tài khoản Operator/Storekeeper để xác minh giao diện.
- Ở IPC, có cả trang tổng quan, kho, tủ/rack và bảo trì.

### Operator

- Server: xem thiết bị/cấu trúc tủ/rack, trạng thái kỹ thuật, cảnh báo, cấu hình
  ngưỡng và bảo trì. Không có quyền hàng hóa/nhập xuất hoặc quản lý tài khoản.
- Chọn SIMULATION → thiết bị/tủ/rack → gửi **Mở/Đóng/Thông gió**, kiểm tra khu vực
  trước khi xác nhận. Chờ trạng thái thực hiện và ghi nhận kết quả lệnh để giải
  phóng thao tác đang chờ trước lệnh tiếp theo.
- IPCSIM: vào **Tủ & rack**, chọn tủ hoạt động, dùng panel điều khiển; các thao
  tác phục hồi yêu cầu snapshot mới, loại lỗi phù hợp và xác nhận.
- IPC REAL: dùng lệnh firmware hỗ trợ; bật Hardware cả Server và IPC, USB/baud
  đúng. Bản firmware hiện chỉ xử lý rack 1; không thử rack chưa có phần cứng.
- Thông gió chủ động chỉ khả dụng với Simulation hiện có. Auto ventilation
  không bị thay đổi bởi RBAC.

### Storekeeper

- Server: xem/tìm sản phẩm, danh mục, vị trí kho, tồn kho và lịch sử giao dịch;
  quản lý dữ liệu hàng hóa theo quyền. Không vào trang kỹ thuật hoặc Users.
- **Nhập / Xuất**: chọn nguồn đúng, sản phẩm, vị trí hợp lệ và số lượng; xem lại
  rồi gửi yêu cầu. Server kiểm tra quyền/dữ liệu và tự tạo lệnh IPC của nghiệp vụ.
- Chờ thiết bị hoàn thành; đối chiếu hàng thực tế, ghi chú và xác nhận kết quả.
  Kiểm tra tồn kho/lịch sử sau xác nhận. `confirmed` ghi nhận kết quả nghiệp vụ,
  không tự chứng minh tủ đã đóng; xem trạng thái thực tế của thiết bị.
- Chuyển/mượn/trả/ghi nhận thủ công theo màn hình hiện có, chỉ ghi sau đối chiếu
  hàng thực tế. RETURN phải tham chiếu BORROW; ADJUST cần lý do/đối soát.
- IPC mở trang kho/lịch sử hàng hóa; không hiện trang tủ điều khiển, kỹ thuật
  hoặc bảo trì. CLOSE/HOME thuộc bước kết thúc giao dịch local chỉ được gọi
  trong journal nghiệp vụ, không phải quyền điều khiển thủ công.
- Không gửi OPEN/CLOSE/VENTILATE/LIGHT trực tiếp, không thêm action/address/payload
  vào request nhập xuất. Backend từ chối trước khi đưa lệnh vào outbox.

### Chung cho cả ba role

Vào **Môi trường** để xem nhiệt độ, độ ẩm, gas/khói, tải trọng nếu nguồn có hỗ trợ;
vào **Cảnh báo môi trường** để xem cảnh báo. Quyền xem không cấp quyền đổi ngưỡng
hoặc điều khiển thông gió. ESP32 `gas` là ADC, `gas_alert` bật khi ADC ≥ 2000;
không diễn giải ADC thành ppm. Storekeeper chỉ xem cảnh báo môi trường ở Server.

## 8. Kiểm tra sau khởi động

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml exec postgres pg_isready -U inventory -d inventory
docker compose --env-file deploy/.env -f deploy/compose.yaml exec server python Server/manage.py showmigrations inventory
docker compose --env-file deploy/.env -f deploy/compose.yaml logs --since 5m --tail 60 mqtt worker server
Invoke-RestMethod http://localhost:8080/api/session
```

Trong UI IPC → System (Admin/Operator), kiểm identity, Server online,
`server_synced=true`, database healthy, Serial/group connected. API tương đương
cần `Authorization: Bearer <EDGE_API_TOKEN>`: `/api/system/health`, `/api/serial/status`.
Server cần Online và revision = acknowledged_revision; nguồn/gán tủ đúng.

Kiểm bằng tài khoản riêng:

| Kiểm tra | Admin | Operator | Storekeeper |
|---|---|---|---|
| Môi trường và cảnh báo môi trường | Xem được | Xem được | Xem được |
| Thiết bị/điều khiển thủ công | Có | Có | Từ chối |
| Hàng hóa/PUT/PICK trên Server | Có | Từ chối | Có |
| Users/gán role | Có | Từ chối | Từ chối |
| Thông gió SIMULATION | Có | Có | Từ chối |

Thiếu login Server phải 401; đã login nhưng thiếu quyền phải 403. Với quyền hợp
lệ, lệnh có thể bị 400 do offline/Serial/sync/pending/capacity/stock hoặc capability
firmware. HTTP 201 chỉ là tạo yêu cầu, không phải bằng chứng chuyển động hoàn tất.
Không chạy thử lệnh trên phần cứng nếu khu vực chưa an toàn.

Regression không dùng database triển khai:

```powershell
$env:SERVER_TEST_SQLITE='1'
.venv/Scripts/python.exe Server/manage.py test Server.inventory --noinput
.venv/Scripts/python.exe -m pytest tests IPCSIM/tests -q
Remove-Item Env:SERVER_TEST_SQLITE
```

Browser và MQTT opt-in cần dependencies kiểm thử riêng; không coi mock UI hoặc
Serial trong test là bằng chứng driver COM/phần cứng thật đã hoạt động.

## 9. Lỗi thường gặp

| Biểu hiện | Nguyên nhân/cách xử lý |
|---|---|
| `couldn't find env file deploy/.env` | Cấu hình thiếu. Cài mới thì sinh cấu hình; deployment cũ thì khôi phục cấu hình/secrets, không thay password DB tùy tiện. |
| Container Server running nhưng API lỗi database/`failed to resolve host postgres` | Postgres có thể đang stopped. Kiểm `ps -a`, `pg_isready` và logs; khởi động lại Postgres, chờ healthy. |
| Sau restart Docker Desktop chỉ Server/web chạy | Compose hiện đã thêm `restart: unless-stopped` cho PostgreSQL. Container cũ cần cập nhật bằng `up -d` sau khi khôi phục `.env`; container bị dừng chủ động vẫn cần khởi động lại. |
| Migration không thấy `0004`/`0005` | Image Server cũ. Build cả server/worker/web/migrate rồi chạy migrate và recreate các service bằng cấu hình đã khôi phục. |
| `No Python at ...` | Venv từ máy khác/hỏng. Tạo venv mới với runtime cài trên máy và cài requirements. |
| `vite`/`tsc` không nhận diện | Chưa `npm ci` đúng frontend hoặc Node không đúng engine. |
| `/ui/` trả 503 | Chưa build `IPCSIM/frontend/dist` trước khi mở IPC/IPCSIM. |
| `[MQTT] Disabled: MQTT_HOST is empty` | Chưa cấu hình broker trong `.env` edge. |
| MQTT TLS/auth lỗi | CA/SAN/hostname, account/password hoặc ACL không khớp; username edge phải là device ID. |
| Broker restart liên tục, `Unable to open pwfile /mosquitto/secrets/passwords` | File secrets thiếu hoặc không đọc được. Khôi phục đúng secrets/account đã dùng, kiểm volume/quyền đọc; không sinh password mới cho hệ thống cũ để che lỗi. |
| Edge Online nhưng không sync | Worker chạy và database healthy chưa? Registry/enabled/assignment đúng? Kiểm revision/ACK. |
| Login IPC lỗi nhưng Server login được | Snapshot chưa đến, token sai hoặc tài khoản chưa có quyền/role đúng; đồng bộ và login lại. |
| 403 sau đổi role | Quyền mới có hiệu lực; IPC có thể yêu cầu login lại sau snapshot mới. |
| Có nhiều role/nhóm Viewer/Supervisor | Admin chọn đúng một role hợp lệ tại Users. Không tự nâng thành Admin. |
| Không có hàng/vị trí để nhập | Bootstrap mặc định không tạo shelf/bin/tồn kho; tạo vị trí và sản phẩm hoặc dùng mẫu development đã nêu. |
| Device Serial unavailable/COM busy | Hai chương trình phải dùng hai đầu cặp COM riêng; đóng Serial Monitor, baud đúng, Start group. |
| `Wait for a fresh, safe Simulation state` | Snapshot cơ khí chưa mới/safe hoặc còn workflow/fault. Chờ reconcile; Operator xử lý nguyên nhân và phục hồi theo UI. |
| Resolve pending operation | Đối chiếu trạng thái thực tế, xác nhận thành công/thất bại theo bằng chứng. Không xóa operation/reset DB để bỏ khóa. |
| REAL `INVALID_RACK` | Firmware hiện chỉ LOCAL_RACK=1; topology sáu rack không chứng minh firmware điều khiển cả sáu. |
| REAL VENTILATE/LIGHT bị từ chối | Firmware chưa hỗ trợ; quyền Operator/Admin không mở rộng capability phần cứng. |
| Container `Up` nhưng chức năng không chạy | `Up` không chứng minh DB, MQTT, sync, Serial hay cơ khí; kiểm đủ các bước ở mục 8. |

## 10. Dừng và khởi động lại

Hoàn tất/đối soát thao tác đang chạy. Dừng Simulation bằng Stop group/đóng GUI;
Ctrl+C các terminal IPC/IPCSIM. Sau đó:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml stop
```

Khởi động lại theo mục 5. Sau thay đổi code Server/RBAC:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml build server worker web migrate
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d postgres mqtt
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm migrate
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d postgres mqtt server worker web
```

Postgres phải chạy/healthy trước `run migrate`. Sau thay đổi frontend edge,
build IPCSIM frontend rồi restart IPC/IPCSIM để phục vụ bundle mới. Chờ snapshot
mới và đăng nhập lại nếu version tài khoản thay đổi. Không dùng reset-development,
`down -v`, xóa SQLite hoặc sửa journal để khởi động/dừng bình thường.

## Điểm khác với tài liệu cũ và phạm vi xác minh

- Tên file gốc thực tế là `START_UP.md`; file này đặt cạnh nó theo yêu cầu.
- ESP32 đã hỗ trợ command/ACK/state qua USB Serial, thay cho mô tả telemetry-only
  trong START_UP/FIRST_TIME_CONFIG cũ. REAL vẫn phụ thuộc phần cứng, các interlock,
  cấu hình Hardware; VENTILATE/LIGHT chưa được firmware hỗ trợ.
- Ba role hiện tại là Admin/Operator/Storekeeper; account demo mới là
  demo-admin/demo-operator/demo-storekeeper, không còn demo-supervisor.
- Edge login dùng snapshot local và version quyền; `SERVER_URL` không thay thế
  cấu hình MQTT. Relative DB/CA paths tính từ thư mục `.env` của launcher.
- Kết quả kiểm thử cụ thể và các phần chưa xác minh được ghi trong báo cáo bàn
  giao. Cặp COM thật, firmware đã nạp, kết nối TLS deploy và toàn bộ luồng trên
  máy mới vẫn cần người vận hành kiểm tra theo mục 8.

Lượt rà soát: suite Server đạt trên SQLite (98 pass, 5 skip) và PostgreSQL 16
kiểm thử riêng (100 pass, 3 skip); pytest IPC/Simulation 352 pass, ba browser
test Server/IPC đạt, hai frontend build thành công. MQTT TCP ba thiết bị đã
kiểm tra được duplicate/reconnect/restart và replay PUT/PICK offline.

Deployment có sẵn tại thời điểm rà soát đang thiếu `.env`/broker passwords và
dùng image chỉ có migration đến 0003. Việc mở được trang login hoặc thấy container
Up không chứng minh deployment đó đã chạy RBAC mới. Cần khôi phục cấu hình,
build/migrate theo hướng dẫn và kiểm tra lại TLS/COM/phần cứng. Xem danh sách
file và kết quả chi tiết tại [RBAC.md](RBAC.md).
