---
name: kiem-tra
description: Chọn và chạy test theo phần mã vừa sửa của Smart Inventory, so với kết quả nền và chỉ ra test nào mới lỗi. Dùng sau khi sửa mã, trước khi commit hoặc khi được yêu cầu kiểm tra.
---

# Kiểm tra thay đổi

1. Xem file đã đổi bằng `git status --short` và `git diff --name-only`. Nếu thay đổi đã commit, so với nhánh gốc.
2. Chọn nhóm test ở bảng dưới. Chạy test sát phần đã sửa trước, rồi mới chạy cả nhóm.
3. Các nhóm độc lập: gọi song song trong cùng một lượt, mỗi nhóm một lệnh. Tối đa 3 tiến trình nặng để máy không thiếu bộ nhớ.
4. So với kết quả nền. Báo ba phần: **lỗi mới**, **lỗi có từ trước**, **test nền trước lỗi nay đạt**. Không gộp lỗi mới vào lỗi nền.

## Chọn nhóm

| File đã sửa | Nhóm cần chạy |
|---|---|
| `ipc_core/**`, `IPC/**`, `IPCSIM/*.py` | E1, E2, S1 |
| `Simulation/**` | E2 |
| `Server/**/*.py` | S1, S2, S3 |
| `IPCSIM/frontend/**` | U1, L; kèm test Node liên quan |
| `Server/frontend/**` | U2, L; kèm test Node liên quan |
| `ESP32/**` | F; đổi khung Serial thì thêm E1 |
| Chỉ tài liệu hoặc `.claude/**` | Không cần test; kiểm tra tên file, tên hàm và liên kết |

S1 chạy cả khi chỉ sửa `ipc_core`, vì `test_offline` dùng mã edge thật để đối soát với Server.

## Lệnh

PowerShell, tại thư mục gốc. Thay `<tạm>` bằng thư mục tạm ngoài repo, mỗi lệnh một thư mục riêng.

```powershell
# E1: lõi edge
$sim = (Get-ChildItem tests -Filter "test_*.py" | Where-Object Name -Match "^test_(simulation|gap_|ventilation|fault_occ|crash)").FullName
$edge = (Get-ChildItem tests -Filter "test_*.py").FullName | Where-Object { $_ -notin $sim }
.venv\Scripts\python.exe -m pytest $edge IPCSIM/tests -q -p no:cacheprovider --basetemp <tạm>\e1

# E2: Simulation (dùng lại $sim ở trên)
.venv\Scripts\python.exe -m pytest $sim -q -p no:cacheprovider --basetemp <tạm>\e2

# S1, S2, S3: Server; đặt biến này trong từng lệnh
$env:SERVER_TEST_SQLITE = "1"
.venv\Scripts\python.exe Server/manage.py test Server.inventory.test_offline Server.inventory.test_operator_session Server.inventory.test_rbac --noinput
.venv\Scripts\python.exe Server/manage.py test Server.inventory.tests Server.inventory.test_console Server.inventory.test_accounts Server.inventory.test_roles Server.inventory.test_ui_locale --noinput
.venv\Scripts\python.exe Server/manage.py test Server.inventory.test_simulation_slots Server.inventory.test_bootstrap Server.inventory.test_location Server.inventory.test_overview Server.inventory.test_server_commands Server.inventory.test_concurrency Server.inventory.test_location_migration Server.inventory.test_migration Server.inventory.test_mqtt_backpressure Server.inventory.test_mqtt_integration Server.inventory.test_process_integration --noinput

# U1, U2: chạy trong từng thư mục frontend; không ghi đè dist
npx tsc --noEmit                                  # chỉ IPCSIM/frontend
npx vite build --outDir <tạm>\ui --emptyOutDir

# L: ngôn ngữ
node tools/check-i18n.cjs; node tools/test-i18n.mjs

# F: firmware, chỉ build
pio run -d ESP32/master -e master_test -e master
pio run -d ESP32/slave -e slave_2 -e slave_3
```

Thêm file `Server/inventory/test_*.py` mới thì đưa vào S1, S2 hoặc S3; ba nhóm phải phủ đủ các module.

Thời gian khi chạy song song: E1 khoảng 30 giây; E2, S1, S2, S3 khoảng 1 phút mỗi nhóm; F khoảng 1 phút mỗi env. Số test: E1 246, E2 221, S1 74, S2 57, S3 45.

6 test bị bỏ qua cần PostgreSQL và broker thử. Chạy khi sửa khóa hoặc MQTT: mở một container `postgres:16` tạm (không dùng cơ sở dữ liệu trong `deploy/`), đặt `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_PASSWORD`, `DJANGO_SECRET_KEY`, `MQTT_INTEGRATION=1`, bỏ `SERVER_TEST_SQLITE`, rồi chạy `test_concurrency`, `test_server_commands`, `test_mqtt_integration`. `test_process_integration` viết theo luồng cũ, chưa đạt.

Test Node: `node tests/<tên>.cjs`. `ipcsim_inventory_workflow_browser` và `ipcsim_fault_recovery_browser` cần đặt `TEST_PYTHON=.venv\Scripts\python.exe` và `PYTHONPATH` là thư mục gốc. Tệp `*_browser.cjs` cần Playwright trong `.tools/ui` và phần lớn đọc `dist/` có sẵn, nên phải build lại trước thì kết quả mới phản ánh mã vừa sửa. Báo trước khi ghi đè `dist/`. `ipcsim_ventilation_browser` cần chạy trước `npx vite preview --port 3001 --host 127.0.0.1` trong `IPCSIM/frontend`. `edge_browser`, `server_browser`, `mqtt_broker` do test tích hợp của Server gọi, không chạy riêng.

Test giao diện chỉ để bảo vệ quyền, gửi lệnh, nhập xuất và khóa an toàn. Không thêm test bố cục, màu sắc.

## Kết quả nền

Windows, 22/12/2026, đo tại commit `6f497ad6`, cập nhật sau khi giao diện IPC build được. Cập nhật 24/12/2026: không còn lỗi nền.

| Nhóm | Kết quả | Test lỗi |
|---|---|---|
| E1 + E2 | 467 đạt | |
| S1 + S2 + S3 | 176 test, 6 bỏ qua | |
| U1 | Đạt | |
| U2 | Đạt | |
| L | Đạt | |
| F | Đạt | |
| Node | 16/16 tệp chạy độc lập đạt (Linux, Chrome) | |

Các test `server_*_browser` đọc `Server/frontend/dist`; build lại giao diện Server trước khi kết luận.

Một test sửa xong thì cập nhật bảng này trong cùng commit.

## Không chạy

- Khởi chạy IPC, IPCSIM hoặc Simulation thật để thay cho test: chúng mở cổng COM và dùng SQLite đang có dữ liệu.
- `pio run -t upload`, `tools/reset_development.ps1`, test MQTT opt-in khi chưa được yêu cầu.
