# Cài đặt và vận hành

Windows, PowerShell, chạy tại thư mục gốc. Đặt lệnh rút gọn cho mỗi cửa sổ PowerShell mới:

```powershell
function dc { docker compose --env-file deploy/.env -f deploy/compose.yaml @args }
$py = ".venv/Scripts/python.exe"
```

## 1. Cài đặt lần đầu

Cần có: Git, Python 3.12 64-bit, Node.js 22.12 trở lên, Docker Desktop (Linux containers), OpenSSL, driver USB Serial và PlatformIO cho ESP32.

```powershell
py -3.12 -m venv .venv
& $py -m pip install -r requirements.txt -r Simulation/requirements.txt
npm.cmd ci --prefix Server/frontend; npm.cmd run build --prefix Server/frontend
npm.cmd ci --prefix IPCSIM/frontend; npm.cmd run build --prefix IPCSIM/frontend
```

### Server và broker

```powershell
& $py tools/configure_deployment.py --host localhost
& $py tools/create_mqtt_certificates.py --host localhost
docker run --rm -it -v "${PWD}/deploy/secrets:/secrets" eclipse-mosquitto:2 mosquitto_passwd /secrets/passwords IPCSIM01
docker run --rm -it -v "${PWD}/deploy/secrets:/secrets" eclipse-mosquitto:2 mosquitto_passwd /secrets/passwords IPC01
docker run --rm -v "${PWD}/deploy/secrets:/secrets" --user 0:0 --entrypoint /bin/sh eclipse-mosquitto:2 -c "chmod 644 /secrets/passwords /secrets/ca.crt /secrets/server.crt /secrets/server.key"
dc build server worker web migrate
dc up -d postgres mqtt
dc exec postgres pg_isready -U inventory -d inventory
dc run --rm migrate
dc run --rm --no-deps server python Server/manage.py bootstrap_inventory
dc run --rm --no-deps server python Server/manage.py createsuperuser
```

- Hai công cụ đầu từ chối ghi đè cấu hình đã có. Mất `deploy/.env` hoặc `deploy/secrets` thì khôi phục từ bản sao; sinh mật khẩu mới không đổi được mật khẩu của PostgreSQL đã có dữ liệu.
- Không dùng `mosquitto_passwd -c` khi thêm tài khoản vì cờ này ghi đè danh sách.
- `bootstrap_inventory` tạo thiết bị và cấu trúc tủ, không tạo hàng hóa hay tồn kho. Thêm `--sim-only --demo-catalog --demo-locations` để có dữ liệu thử.
- Dùng ESP32 thật thì đặt `HARDWARE_ENABLED=1` trong `deploy/.env`.

### IPC và IPCSIM

Sao chép `.env.example` thành `.env` trong `IPC/` và `IPCSIM/`, rồi điền:

| Biến | IPCSIM | IPC |
|---|---|---|
| `EDGE_API_TOKEN` | Sinh riêng: `& $py -c "import secrets; print(secrets.token_urlsafe(32))"` | Sinh riêng |
| `MQTT_PASSWORD` | Mật khẩu tài khoản `IPCSIM01` | Mật khẩu tài khoản `IPC01` |
| `SERIAL_PORT` | Để trống khi dùng nhiều nhóm | Cổng của Master |
| `SERIAL_GROUP_PORTS` | `{"1":"socket://127.0.0.1:7101","2":"socket://127.0.0.1:7102"}` | `{}` |
| `SERIAL_BAUDRATE` | 9600 | 115200 |
| `HARDWARE_ENABLED`, `HARDWARE_RACK_COUNT` | Không dùng | `true`; 3 hoặc 6 theo firmware đã nạp |

Kiểm tra cấu hình, không in mật khẩu: `& $py tools/check_configuration.py --env IPCSIM/.env --network`

### Hai IPCSIM

IPCSIM01 giữ tủ 1–11, IPCSIM02 giữ tủ 12–22.

```powershell
& $py tools/create_ipcsim_instance.py --device-id IPCSIM02 --api-port 8001
dc restart mqtt
```

IPCSIM và Simulation nối nhau qua `tools/serial_bridge.py`: nhóm n dùng `socket://127.0.0.1:<7100+n>` ở cả hai phía (nhóm 1 là 7101, nhóm 22 là 7122), không cần driver. Cặp COM ảo vẫn dùng được, mỗi nhóm một cặp, nhưng Windows 11 bật Secure Boot chặn driver com0com (Code 52); không tắt Secure Boot để cài.

Khóa trong `SERIAL_GROUP_PORTS` là số nhóm 1–22; biến `SIMULATION_SERIAL_PORT_<n>` của Simulation đánh số từ 0, tức nhóm 12 là `_11`. Nhóm không khai báo thì ngoại tuyến.

Cơ sở dữ liệu cũ còn để IPCSIM01 giữ cả 22 tủ: sao lưu trước, xử lý hết lệnh đang chờ, rồi vào System Configuration đặt lại số tủ Simulation là 22.

## 2. Chạy hằng ngày

```powershell
dc up -d postgres mqtt; dc up -d server worker web          # Cửa sổ 1: Server
& $py IPC/main.py                                            # Cửa sổ 2: IPC
& $py IPCSIM/main.py                                         # Cửa sổ 3: IPCSIM01
& $py IPCSIM/main.py --env IPCSIM/instances/IPCSIM02/.env    # Cửa sổ 4: IPCSIM02
& $py tools/serial_bridge.py                                 # Cửa sổ 5: cầu nối, mở trước Simulation
0..21 | % { Set-Item "env:SIMULATION_SERIAL_PORT_$_" "socket://127.0.0.1:$(7101+$_)" }; & $py Simulation/main.py   # Cửa sổ 6: bấm Start
```

| Giao diện | Địa chỉ | Đăng nhập |
|---|---|---|
| Server | `http://localhost:8080` | Tài khoản |
| Django Admin | `http://localhost:8080/admin/` | Admin |
| IPCSIM01, IPC | `http://127.0.0.1:8000/ui/`, `http://127.0.0.1:8002/ui/` | Token của thiết bị, sau đó tài khoản |

Tài khoản mới phải chờ đồng bộ mới đăng nhập được khi IPC mất kết nối với Server.

Hệ thống sẵn sàng khi trang Devices của Server hiện thiết bị Online và revision đã đồng bộ, IPC báo Serial đã kết nối. Container ở trạng thái `Up` chưa đủ để kết luận.

Dừng: hoàn tất thao tác đang chạy, đóng Simulation, Ctrl+C IPC và IPCSIM, rồi `dc stop`. Không dùng `down -v` vì sẽ xóa dữ liệu.

Sau khi sửa mã Server: `dc build server worker web migrate`, `dc run --rm migrate`, `dc up -d server worker web`. Sau khi sửa giao diện IPC: build lại `IPCSIM/frontend` rồi khởi động lại IPC, IPCSIM.

## 3. Sao lưu và phục hồi

Bản sao chứa tài khoản và mật khẩu đã băm: giữ trong `runtime/` (Git bỏ qua) hoặc ổ riêng, không commit. Sao chép kèm `deploy/.env`, `deploy/secrets/` và các file `.env` của IPC, vì thiếu chúng thì không mở lại được hệ thống.

### Sao lưu

Chạy được khi hệ thống đang hoạt động. Công cụ chỉ đọc cơ sở dữ liệu đang dùng và từ chối ghi đè file đã có.

```powershell
& $py tools/backup.py server runtime/backup/server-20261224.dump
& $py tools/backup.py edge IPC/runtime/IPC01.sqlite3 runtime/backup/IPC01-20261224.sqlite3
```

- Đường dẫn SQLite là `DB_PATH` trong `.env` của từng IPC, IPCSIM, tính từ thư mục chứa `.env` đó.
- Bản sao Server được phục hồi thử vào một cơ sở dữ liệu tạm rồi so số bản ghi của mọi bảng; lệnh chỉ báo xong khi khớp. Bản sao SQLite được kiểm tra toàn vẹn và ghi số bản ghi, mã SHA-256 vào file `.json` bên cạnh.
- Không sao chép tay file `.sqlite3` khi IPC đang chạy, vì dữ liệu mới còn nằm trong file `-wal`.

### Phục hồi Server

Phục hồi vào cơ sở dữ liệu mới, giữ nguyên cơ sở dữ liệu cũ dưới tên khác:

```powershell
dc stop server worker
dc cp runtime/backup/server-20261224.dump postgres:/tmp/restore.dump
dc exec -T postgres createdb -U inventory inventory_new
dc exec -T postgres pg_restore -U inventory -d inventory_new --exit-on-error /tmp/restore.dump
dc exec -T postgres psql -U inventory -d postgres -c "ALTER DATABASE inventory RENAME TO inventory_old" -c "ALTER DATABASE inventory_new RENAME TO inventory"
dc run --rm migrate
dc up -d server worker web
```

Chỉ xóa `inventory_old` sau khi đã đối chiếu tồn kho. Giao dịch IPC gửi về sau thời điểm sao lưu không có trong bản sao và IPC không tự gửi lại, nên phải đối chiếu bằng tay. IPC có giao dịch như vậy chưa nhận dữ liệu từ Server cho đến khi revision của Server vượt mốc của giao dịch đó.

### Phục hồi IPC, IPCSIM

Dừng IPC, sao chép bản sao thành một file mới, đổi `DB_PATH` sang file đó rồi khởi động lại; giữ file cũ. `DEVICE_ID` phải trùng với bản sao. Khi IPC kết nối lại, giao dịch gửi trùng không làm Server cập nhật hai lần. Lệnh chờ phê duyệt có trong bản sao có thể đã cũ: bấm Hủy, không phê duyệt.

## 4. Lỗi thường gặp

| Biểu hiện | Cách xử lý |
|---|---|
| `failed to resolve host postgres` | PostgreSQL chưa chạy. `dc up -d postgres`, chờ `pg_isready` |
| `password authentication failed` | Khôi phục `POSTGRES_PASSWORD` cũ trong `deploy/.env` |
| Broker khởi động lại liên tục, không mở được `passwords` | Thiếu hoặc không đọc được `deploy/secrets`. Khôi phục và chạy lại lệnh `chmod` ở mục 1 |
| `/ui/` trả 503 | Chưa build `IPCSIM/frontend` |
| Lỗi TLS hoặc xác thực MQTT | Kiểm tra CA, tên máy, mật khẩu; tên tài khoản broker phải trùng `DEVICE_ID` |
| Thiết bị Online nhưng không đồng bộ | Kiểm tra `worker`, thiết bị đã bật và đã được gán tủ; so sánh revision |
| Đăng nhập Server được, IPC không được | Chưa đồng bộ tài khoản, sai token hoặc tài khoản chưa có vai trò |
| COM bận | Đóng Serial Monitor; Simulation và IPCSIM phải dùng hai đầu khác nhau |
| `Wait for a fresh, safe Simulation state` | Chờ snapshot mới hoặc xử lý lỗi của nhóm trên giao diện |
| `Resolve pending operation` | Đối chiếu thực tế rồi xác nhận kết quả lệnh cũ. Không xóa dữ liệu để bỏ khóa |
| Lỗi ESP32 | [ESP32/README.md](../ESP32/README.md#5-xử-lý-sự-cố) |

`tools/reset_development.ps1` xóa toàn bộ dữ liệu phát triển. Không dùng để khởi động bình thường.
