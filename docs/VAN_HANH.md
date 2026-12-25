# Cài đặt và vận hành

Dùng PowerShell trên Windows, chạy tại thư mục gốc. Mỗi cửa sổ mới cần đặt hai lệnh rút gọn này trước:

```powershell
function dc { docker compose --env-file deploy/.env -f deploy/compose.yaml @args }   # điều khiển Server
$py = ".venv/Scripts/python.exe"                                                      # Python của dự án
```

Máy đã cài xong thì đi thẳng tới [mục 2](#2-chạy-hằng-ngày).

## 1. Cài đặt lần đầu

Cần có: Git, Python 3.12 64-bit, Node.js 22.12 trở lên, Docker Desktop, OpenSSL. Dùng ESP32 thật thì thêm driver USB Serial và PlatformIO.

### Bước 1. Cài thư viện và build giao diện

```powershell
py -3.12 -m venv .venv                                                                   # môi trường Python riêng
& $py -m pip install -r requirements.txt -r Simulation/requirements.txt                  # thư viện Python
npm.cmd ci --prefix IPCSIM/frontend; npm.cmd run build --prefix IPCSIM/frontend          # giao diện chung của IPC, IPCSIM
```

### Bước 2. Tạo cấu hình Server và tài khoản MQTT

```powershell
& $py tools/configure_deployment.py --host localhost          # sinh deploy/.env và mật khẩu Server
& $py tools/create_mqtt_certificates.py --host localhost      # chứng chỉ mã hóa đường truyền MQTT
# Tài khoản MQTT để Server nhận ra từng thiết bị; ghi lại mật khẩu cho bước 4
docker run --rm -it -v "${PWD}/deploy/secrets:/secrets" eclipse-mosquitto:2 mosquitto_passwd /secrets/passwords IPC01
docker run --rm -it -v "${PWD}/deploy/secrets:/secrets" eclipse-mosquitto:2 mosquitto_passwd /secrets/passwords IPCSIM01
# Cho broker quyền đọc các file trên
docker run --rm -v "${PWD}/deploy/secrets:/secrets" --user 0:0 --entrypoint /bin/sh eclipse-mosquitto:2 -c "chmod 644 /secrets/passwords /secrets/ca.crt /secrets/server.crt /secrets/server.key"
```

- Không thêm cờ `-c` vào `mosquitto_passwd`: cờ này xóa các tài khoản đã có.
- Dùng ESP32 thật thì đặt `HARDWARE_ENABLED=1` trong `deploy/.env`.

### Bước 3. Khởi động Server và tạo dữ liệu ban đầu

```powershell
dc up -d --build                                               # build, tạo bảng dữ liệu, chạy Server
dc exec server python Server/manage.py bootstrap_inventory --demo-stock   # khai báo thiết bị, tủ và hàng hóa mẫu
dc exec server python Server/manage.py createsuperuser                    # tài khoản Admin đầu tiên
```

`--demo-stock` tạo gói dữ liệu để thử nhập, xuất ngay: 20 vật phẩm, một ô chứa cho mỗi giá và tồn kho ban đầu ở cả 23 tủ. Không tạo lệnh, lỗi giả hay tài khoản đăng nhập.

- Dùng thật thì bỏ cờ này. Lệnh cũng từ chối tạo hàng mẫu khi đã có vật phẩm thật.
- Hệ thống đã cài từ trước vẫn thêm được bằng đúng lệnh trên. Chạy lại không nạp thêm tồn kho và không đổi giá đã có ô chứa.

### Bước 4. Cấu hình IPC và IPCSIM

Sao chép `.env.example` thành `.env` trong `IPC/` và `IPCSIM/`, rồi điền:

| Biến | IPC | IPCSIM | Để làm gì |
|---|---|---|---|
| `MQTT_HOST` | `127.0.0.1` | `127.0.0.1` | Địa chỉ broker |
| `MQTT_CA` | `../deploy/secrets/ca.crt` | `../deploy/secrets/ca.crt` | Kiểm tra đúng broker |
| `MQTT_PASSWORD` | Mật khẩu `IPC01` ở bước 2 | Mật khẩu `IPCSIM01` | Đăng nhập broker |
| `SERIAL_PORT` | Cổng của ESP32 Master, ví dụ `COM5` | Để trống | Kết nối phần cứng |
| `SERIAL_GROUP_PORTS` | `{}` | Kết quả lệnh bên dưới | Kết nối từng nhóm của Simulation |
| `HARDWARE_ENABLED`, `HARDWARE_RACK_COUNT` | `true`; 3 hoặc 6 theo firmware | Giữ nguyên | Bật điều khiển ESP32 |

```powershell
& $py -c "import json; print(json.dumps({str(g): f'socket://127.0.0.1:{7100+g}' for g in range(1, 12)}))"   # SERIAL_GROUP_PORTS cho nhóm 1-11
& $py tools/check_configuration.py --env IPCSIM/.env --network  # kiểm tra cấu hình, không in mật khẩu
```

### Bước 5. Thêm IPCSIM02

IPCSIM01 giữ tủ 1–11, IPCSIM02 giữ tủ 12–22.

```powershell
& $py tools/create_ipcsim_instance.py --device-id IPCSIM02 --api-port 8001   # tự sinh .env và tài khoản MQTT
dc restart mqtt                                                               # broker nhận tài khoản mới
```

Sau đó điền `SERIAL_GROUP_PORTS` trong `IPCSIM/instances/IPCSIM02/.env` bằng lệnh ở bước 4, đổi `range(1, 12)` thành `range(12, 23)`.

## 2. Chạy hằng ngày

Mở theo thứ tự, mỗi lệnh từ dòng 2 một cửa sổ. Không dùng phần nào thì bỏ dòng đó.

```powershell
dc up -d                                                     # 1. Server, cơ sở dữ liệu, broker
& $py tools/serial_bridge.py                                 # 2. Cầu nối IPCSIM với Simulation
& $py IPCSIM/main.py                                         # 3. IPCSIM01, tủ 1-11
& $py IPCSIM/main.py --env IPCSIM/instances/IPCSIM02/.env    # 4. IPCSIM02, tủ 12-22
0..21 | % { Set-Item "env:SIMULATION_SERIAL_PORT_$_" "socket://127.0.0.1:$(7101+$_)" }; & $py Simulation/main.py   # 5. Simulation, rồi bấm Start ở từng nhóm
& $py IPC/main.py                                            # 6. IPC, khi có ESP32 thật
```

Không đặt biến ở dòng 5 thì chọn `socket://127.0.0.1:71xx` có sẵn trong ô cổng của từng nhóm trước khi bấm Start.

| Giao diện | Địa chỉ | Đăng nhập |
|---|---|---|
| Server | `http://localhost:8080` | Tài khoản |
| Django Admin | `http://localhost:8080/admin/` | Tài khoản Admin |
| IPCSIM01 | `http://127.0.0.1:8000/ui/` | Tài khoản Server |
| IPCSIM02 | `http://127.0.0.1:8001/ui/` | Như trên |
| IPC | `http://127.0.0.1:8002/ui/` | Như trên |

**Sẵn sàng khi:** trang Devices của Server hiện thiết bị Online, revision đã đồng bộ, và IPC báo Serial đã kết nối.

**Dừng:** hoàn tất thao tác đang chạy, đóng Simulation, bấm Ctrl+C ở IPC, IPCSIM và cầu nối, rồi `dc stop`. Không dùng `dc down -v` vì lệnh này xóa dữ liệu.

**Sau khi sửa mã:**

```powershell
dc up -d --build                                # mã hoặc giao diện Server
npm.cmd run build --prefix IPCSIM/frontend      # giao diện IPC; sau đó khởi động lại IPC, IPCSIM
```

## 3. Sao lưu và phục hồi

Bản sao có tài khoản và mật khẩu đã băm: giữ trong `runtime/` hoặc ổ riêng, không commit. Chép kèm `deploy/.env`, `deploy/secrets/` và các `.env` của IPC, vì thiếu chúng thì không mở lại được hệ thống.

### Sao lưu

Chạy được khi hệ thống đang hoạt động. Đổi ngày trong tên file, vì công cụ không ghi đè file cũ.

```powershell
& $py tools/backup.py server runtime/backup/server-20261224.dump                               # Server; tự phục hồi thử để kiểm tra
& $py tools/backup.py edge IPC/runtime/IPC01.sqlite3 runtime/backup/IPC01-20261224.sqlite3     # một IPC hoặc IPCSIM
```

- Đường dẫn SQLite là `DB_PATH` trong `.env`, tính từ thư mục chứa `.env` đó.
- Không chép tay file `.sqlite3` khi IPC đang chạy: dữ liệu mới còn nằm trong file `-wal`.

### Phục hồi Server

Phục hồi vào cơ sở dữ liệu mới, giữ bản cũ dưới tên `inventory_old`:

```powershell
dc stop server worker                                                          # ngừng ghi dữ liệu
dc cp runtime/backup/server-20261224.dump postgres:/tmp/restore.dump           # đưa bản sao vào container
dc exec -T postgres createdb -U inventory inventory_new                        # tạo cơ sở dữ liệu mới
dc exec -T postgres pg_restore -U inventory -d inventory_new --exit-on-error /tmp/restore.dump                 # nạp bản sao
dc exec -T postgres psql -U inventory -d postgres -c "ALTER DATABASE inventory RENAME TO inventory_old" -c "ALTER DATABASE inventory_new RENAME TO inventory"   # đổi sang bản mới
dc up -d                                                                       # cập nhật bảng và chạy lại
```

- Chỉ xóa `inventory_old` sau khi đã đối chiếu tồn kho.
- Giao dịch IPC gửi sau thời điểm sao lưu không có trong bản sao và IPC không tự gửi lại, nên phải đối chiếu bằng tay. IPC đó chưa nhận dữ liệu từ Server cho đến khi revision của Server vượt mốc của giao dịch.

### Phục hồi IPC, IPCSIM

1. Dừng IPC, chép bản sao thành một file mới, giữ file cũ.
2. Đổi `DB_PATH` sang file mới. `DEVICE_ID` phải trùng với bản sao.
3. Khởi động lại. Giao dịch gửi trùng không bị Server tính hai lần.
4. Lệnh chờ phê duyệt có trong bản sao có thể đã cũ: bấm Hủy, không phê duyệt.

## 4. Lỗi thường gặp

| Biểu hiện | Cách xử lý |
|---|---|
| `failed to resolve host postgres` | Chạy `dc up -d` |
| `password authentication failed` | Khôi phục `deploy/.env` cũ; mật khẩu sinh mới không khớp dữ liệu đã có |
| Broker khởi động lại liên tục | Thiếu hoặc không đọc được `deploy/secrets`: khôi phục, chạy lại lệnh `chmod` ở bước 2 |
| Lỗi TLS hoặc xác thực MQTT | Kiểm tra `MQTT_CA`, `MQTT_PASSWORD`; tên tài khoản MQTT phải trùng `DEVICE_ID` |
| `/ui/` trả 503 | Build `IPCSIM/frontend` |
| Đăng nhập Server được, IPC không được | Tài khoản chưa có vai trò, hoặc tài khoản mới chưa đồng bộ khi IPC mất kết nối |
| Thiết bị Online nhưng không đồng bộ | Xem `dc logs worker`; kiểm tra thiết bị đã bật và đã được gán tủ |
| Nhóm Simulation ngoại tuyến | Cầu nối chưa chạy, chưa bấm Start, hoặc thiếu nhóm trong `SERIAL_GROUP_PORTS`. Nhóm n dùng cổng 7100+n |
| Phê duyệt lệnh báo `Reconcile a fresh Simulation snapshot`, giao diện IPC chậm | `SERVER_URL` trong `.env` phải dùng `127.0.0.1`, không dùng `localhost`: Windows mất thêm 2 giây cho mỗi lần gọi Server. Sửa rồi chạy lại IPC, IPCSIM |
| COM bận (ESP32) | Đóng Serial Monitor hoặc chương trình khác đang giữ cổng |
| `Wait for a fresh, safe Simulation state` | Chờ vài giây, hoặc xử lý lỗi của nhóm trên giao diện |
| `Resolve pending operation` | Đối chiếu thực tế rồi xác nhận lệnh cũ. Không xóa dữ liệu để bỏ khóa |
| IPCSIM01 còn giữ cả 22 tủ (dữ liệu cũ) | Sao lưu, xử lý hết lệnh chờ, rồi đặt lại số tủ Simulation là 22 trong System Configuration |
| Lỗi ESP32 | [ESP32/README.md](../ESP32/README.md#5-xử-lý-sự-cố) |

Không cần cặp COM ảo. Windows 11 bật Secure Boot chặn driver com0com (Code 52); không tắt Secure Boot để cài.

`tools/reset_development.ps1` xóa toàn bộ dữ liệu phát triển, không dùng để khởi động.
