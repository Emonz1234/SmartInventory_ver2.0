# Test chia 22 tủ Simulation cho hai IPCSIM

Phân chia (định nghĩa duy nhất tại `SIMULATION_OWNERS` trong `Server/inventory/simulation_slots.py`):

| IPCSIM | Tủ | Group | Serial address |
|---|---|---|---|
| IPCSIM01 | SIM-C01..C11 | 1–11 | 1–66 |
| IPCSIM02 | SIM-C12..C22 | 12–22 | 67–132 |

Address = `(cabinet_index - 1) * 6 + rack_index`; số tủ, rack và address không đổi so với trước.

Mọi lệnh chạy bằng PowerShell tại thư mục gốc `SmartInventory_ver2.0`. **Chỉ test trên database development hoặc bản sao.** Các giá trị `<...>` tự điền.

---

## Bước 0 — Test tự động

```powershell
$env:SERVER_TEST_SQLITE='1'; $env:PYTHONIOENCODING='utf-8'
.venv/Scripts/python.exe Server/manage.py test Server.inventory.test_simulation_slots Server.inventory.test_bootstrap Server.inventory.test_location Server.inventory.test_overview
.venv/Scripts/python.exe -m pytest tests/test_simulation_split_instances.py -q
Remove-Item Env:SERVER_TEST_SQLITE
```

Kỳ vọng: `Ran 35 tests ... OK` và `3 passed`.

---

## Bước 1 — Backup database (bắt buộc)

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d postgres
New-Item -ItemType Directory -Force runtime/backup
docker compose --env-file deploy/.env -f deploy/compose.yaml exec -T postgres pg_dump -U inventory -d inventory -Fc -f /tmp/before_split.dump
docker compose --env-file deploy/.env -f deploy/compose.yaml cp postgres:/tmp/before_split.dump runtime/backup/before_split.dump
```

Kiểm tra `runtime/backup/before_split.dump` tồn tại và có dung lượng > 0.

---

## Bước 2 — Rebuild Server để nạp code mới

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d postgres mqtt
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build server worker web
docker compose --env-file deploy/.env -f deploy/compose.yaml ps -a
```

Kỳ vọng: postgres healthy; mqtt/server/worker/web running; migrate exit 0. Đăng nhập Admin tại http://localhost:8080.

---

## Bước 3 — Kiểm tra trạng thái database

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm --no-deps server python Server/manage.py shell -c "from Server.inventory.models import Cabinet; from django.db.models import Count; print(list(Cabinet.objects.filter(domain='IPCSIM').values('device_id').annotate(n=Count('id')).order_by('device_id')))"
```

| Kết quả | Trường hợp | Làm tiếp |
|---|---|---|
| `IPCSIM01 n=11`, `IPCSIM02 n=11` | Đã chia | Bước 5 |
| `IPCSIM01 n=22`, không có IPCSIM02 | Database cũ | Bước 4A |
| Danh sách rỗng | Database mới | Bước 4C |

### Bước 4A — Chuyển database cũ

1. Dừng mọi thao tác Simulation; không còn lệnh đang chờ/chưa rõ.
2. Server → **System Configuration → Devices** → đặt **số tủ Simulation = 22**, nhập lại mật khẩu Admin → lưu.
3. Kỳ vọng: IPCSIM02 được tạo, C12–C22 chuyển sang IPCSIM02, address giữ nguyên. Nếu báo **pending**: còn lệnh chưa xong, không có gì bị thay đổi; xử lý lệnh đó rồi làm lại.
4. Chạy lại Bước 3, kỳ vọng 11/11.

`bootstrap_inventory` **không** tự chuyển tủ; trên database cũ nó báo `no reassignment performed` (đúng thiết kế, không đổi dữ liệu).

### Bước 4C — Database mới

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm --no-deps server python Server/manage.py bootstrap_inventory
```

Kết quả `cabinets_added: 0, racks_added: 0` nghĩa là topology đã có sẵn — chạy Bước 3 để xác nhận.

### Ghi chú về `validate_locations`

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm --no-deps server python Server/manage.py validate_locations
```

Có thể báo `Operation <id>: mismatched location/device` cho lệnh cũ (thường là dữ liệu demo) tạo trên IPCSIM01 trước khi C12–C22 chuyển sang IPCSIM02. Kiểm tra trạng thái (chỉ đọc):

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm --no-deps server python Server/manage.py shell -c "from Server.inventory.models import Operation; [print(o.pk, o.device_id, o.rack.cabinet.code, o.rack.cabinet.device_id, o.state) for o in Operation.objects.select_related('rack__cabinet') if o.device_id != o.rack.cabinet.device_id]"
```

- State `confirmed` / `failed` / `cancelled`: lịch sử, không chặn vận hành — bỏ qua.
- State khác (`queued`, `sent`, `uncertain`, `expired`...): **dừng test**, xử lý lệnh đó trước.

---

## Bước 5 — Cặp COM ảo

Mỗi group cần **một cặp COM ảo riêng**: IPCSIM giữ một đầu, Simulation giữ đầu còn lại. Không dùng cổng Bluetooth hay COM thật.

Liệt kê cổng hiện có:

```powershell
Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\(COM\d+\)' } | Select-Object -ExpandProperty Name
```

Trên máy dev hiện tại (đã kiểm tra 2026-11-26): COM1↔COM2 là cặp HHD Bridged; COM3/COM4 là Bluetooth (không dùng). Cần tạo thêm một cặp cho group 12 bằng **HHD Virtual Serial Port Tools → Create Local Bridge** với hai số COM chưa dùng (ví dụ COM5↔COM6). Xác nhận lại trong ứng dụng HHD trước khi test.

| Group | Tủ | IPCSIM | Đầu IPCSIM | Đầu Simulation |
|---|---|---|---|---|
| 1 | SIM-C01 | IPCSIM01 | `<B1>` (vd COM1) | `<A1>` (vd COM2) |
| 12 | SIM-C12 | IPCSIM02 | `<B12>` (vd COM5) | `<A12>` (vd COM6) |

---

## Bước 6 — Instance IPCSIM02

Nếu đã có `IPCSIM/instances/IPCSIM02/.env` thì bỏ qua bước này. Nếu chưa:

```powershell
.venv/Scripts/python.exe tools/create_ipcsim_instance.py --device-id IPCSIM02 --api-port <PORT>
docker compose --env-file deploy/.env -f deploy/compose.yaml restart mqtt
```

`<PORT>` là port trống, không dùng 8000 (IPCSIM01), 8002 (IPC), 8080 (web). Script tạo DB, token API và tài khoản MQTT riêng.

---

## Bước 7 — Cấu hình COM

`IPCSIM/.env` (IPCSIM01) — chỉ dùng key "1".."11":

```dotenv
SERIAL_PORT=
SERIAL_GROUP_PORTS={"1":"<B1>"}
SERIAL_BAUDRATE=9600
```

`IPCSIM/instances/IPCSIM02/.env` — chỉ dùng key "12".."22":

```dotenv
SERIAL_PORT=
SERIAL_GROUP_PORTS={"12":"<B12>"}
SERIAL_BAUDRATE=9600
```

Muốn test thêm group: thêm cặp COM và key tương ứng, ví dụ `{"1":"<B1>","2":"<B2>"}`. Group không khai báo được coi là offline.

Kiểm tra cấu hình (không in secrets):

```powershell
.venv/Scripts/python.exe tools/check_configuration.py --env IPCSIM/.env --network
.venv/Scripts/python.exe tools/check_configuration.py --env IPCSIM/instances/IPCSIM02/.env --network
```

---

## Bước 8 — Khởi động

Terminal 1 — IPCSIM01:

```powershell
.venv/Scripts/python.exe IPCSIM/main.py
```

Terminal 2 — IPCSIM02:

```powershell
.venv/Scripts/python.exe IPCSIM/main.py --env IPCSIM/instances/IPCSIM02/.env
```

Terminal 3 — Simulation (biến dùng index 0-based: group 1 = `_0`, group 12 = `_11`):

```powershell
$env:SIMULATION_SERIAL_PORT_0='<A1>'
$env:SIMULATION_SERIAL_PORT_11='<A12>'
.venv/Scripts/python.exe Simulation/main.py
```

Trong GUI kiểm tra group 1 chọn `<A1>`, group 12 chọn `<A12>`, rồi **Start** cả hai.

---

## Bước 9 — Kiểm tra kết nối

| Nơi kiểm tra | Kỳ vọng |
|---|---|
| Server → Devices | IPCSIM01 và IPCSIM02 **Online**, revision synchronized |
| UI IPCSIM01 http://127.0.0.1:8000/ui/ | Server connected, server_synced; chỉ thấy SIM-C01..C11; group 1 online |
| UI IPCSIM02 `http://127.0.0.1:<PORT>/ui/` | Token = `EDGE_API_TOKEN` trong `.env` của IPCSIM02; chỉ thấy SIM-C12..C22; group 12 online |
| Server → Inventory (SIMULATION) | C01 thuộc IPCSIM01, C12 thuộc IPCSIM02 |

---

## Bước 10 — Kịch bản kiểm tra

| # | Thao tác | Kỳ vọng | Kết quả |
|---|---|---|---|
| 1 | OPEN Rack 1 của SIM-C01 | Chỉ group 1 trong Simulation chuyển động; log chỉ ở terminal 1 (address 1) | ☐ |
| 2 | OPEN Rack 1 của SIM-C12 | Chỉ group 12 chuyển động; log chỉ ở terminal 2 (address 67) | ☐ |
| 3 | Lệnh ở C01 rồi ngay lập tức lệnh ở C12 | Lệnh C12 vẫn được nhận, không bị chặn bởi IPCSIM01 | ☐ |
| 4 | Hai lệnh liên tiếp ở C01 rồi C02 | Lệnh thứ hai chờ lệnh đầu xong (hành vi cũ, đúng thiết kế) | ☐ |
| 5 | Tạo fault ở group 12 trong Simulation | Fault chỉ hiện ở IPCSIM02 / C12 | ☐ |
| 6 | Recovery (Home/Resume theo UI) cho C12 | Lệnh recovery chỉ đi tới group 12 | ☐ |
| 7 | PUT/PICK ở C01 (UI IPCSIM01) và ở C12 (UI IPCSIM02) | Mỗi giao dịch đúng thiết bị; tồn kho bên kia không đổi | ☐ |
| 8 | Ctrl+C terminal 1 (tắt IPCSIM01) | ~45 giây sau IPCSIM01 Offline, C01–C11 bị chặn; **IPCSIM02 vẫn Online**, lệnh C12 vẫn chạy | ☐ |
| 9 | Chạy lại IPCSIM01 | Tự Online và sync lại; IPCSIM02 không gián đoạn | ☐ |
| 10 | Stop group 12 trong Simulation | Chỉ C12 mất kết nối; C01 bình thường | ☐ |
| 11 | Start lại group 12 | C12 online trở lại | ☐ |

Nếu bước nào khác kỳ vọng: ghi lại số bước, log terminal của instance tương ứng và ảnh màn hình Server → Devices.

---

## Bước 11 — Dừng

Ctrl+C hai IPCSIM, đóng Simulation, rồi:

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml stop
```

Không dùng `down -v` (xóa dữ liệu).

---

## Bước 12 — Khôi phục (chỉ khi muốn quay về trước Bước 4A)

```powershell
docker compose --env-file deploy/.env -f deploy/compose.yaml stop server worker
docker compose --env-file deploy/.env -f deploy/compose.yaml cp runtime/backup/before_split.dump postgres:/tmp/before_split.dump
docker compose --env-file deploy/.env -f deploy/compose.yaml exec -T postgres pg_restore -U inventory -d inventory --clean --if-exists /tmp/before_split.dump
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d server worker
```

---

## Hạn chế đã biết

- Mỗi IPCSIM vẫn xử lý lệnh tuần tự trên 11 tủ của nó (lệnh chưa xong chặn lệnh mới của cùng IPCSIM).
- Lịch sử Operation/PhysicalTransaction cũ của C12–C22 vẫn ghi IPCSIM01 nên `validate_locations` có thể báo lệch.
- `tools/reset_development.ps1` chỉ xử lý IPCSIM01.
- Một `SERIAL_PORT` đơn chỉ phục vụ một group; dùng `SERIAL_GROUP_PORTS` cho nhiều group.
