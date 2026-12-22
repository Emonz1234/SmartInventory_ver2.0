---
paths:
  - "Simulation/**"
---

# Simulation

- 22 nhóm × 6 giá. Địa chỉ giá: `(cabinet_index - 1) * 6 + rack_index`, từ 1 đến 132. Hằng số ở `Simulation/topology.py`; Server và edge cùng dựa vào quy ước này.
- Hai IPCSIM chia nhau nhóm 1–11 và 12–22. Cách chạy: `docs/TEST_TWO_IPCSIM.md`; phân chia ở `Server/inventory/simulation_slots.py`.
- `gap_controller.py` giữ quy tắc cơ khí (khoảng trống, vị trí, lỗi, phục hồi) và không phụ thuộc giao diện. `virtual_serial/virtual_master_controller.py` nối nó với Serial ảo. `main.py` chỉ hiển thị và nhận thao tác.
- Mỗi nhóm có một khoảng trống, vì vậy chỉ một lối đi được mở. Không bỏ qua `_assert_invariants` để test đạt.
- Sau lỗi, chỉ tiếp tục qua RESUME, ABORT hoặc HOME kèm đúng `fault_id`. Không tự xóa lỗi.
- Đổi snapshot hoặc lệnh JSON thì sửa cùng lúc `ipc_core/recovery_service.py`.
- Hỗ trợ VENTILATE và LIGHT; firmware ESP32 thì không. Không suy hành vi của thiết bị này từ thiết bị kia.

Test giao diện PyQt chạy không cần màn hình. Bộ test: `tests/test_gap_*.py`, `tests/test_simulation*.py`, `tests/test_ventilation.py`.
