# Vai trò và quyền

Khai báo tại `Server/inventory/permissions.py`. Mỗi tài khoản có đúng một vai trò; superuser luôn là Admin, `is_staff` riêng lẻ thì không.

| Chức năng | Quyền | Admin | Operator | Storekeeper |
|---|---|---|---|---|
| Xem tổng quan, môi trường, cảnh báo môi trường | `dashboard.view`, `environment.view`, `alarm.view` | Có | Có | Có |
| Xem thiết bị, tủ, giá | `ipc.view`, `cabinet.view` | Có | Có | Không |
| Điều khiển trực tiếp, STOP, RESET, phục hồi lỗi | `cabinet.control` | Có | Có | Không |
| Quản lý thiết bị, ngưỡng, xác nhận cảnh báo | `ipc.manage`, `system.manage`, `alarm.acknowledge` | Có | Có | Không |
| Xem và quản lý hàng hóa, vị trí | `inventory.view`, `inventory.create`, `inventory.update`, `inventory.delete` | Có | Không | Có |
| Nhập, xuất, phê duyệt lệnh nhập, xuất, điều chỉnh tại IPC | `inventory.move` | Có | Không | Có |
| Phê duyệt OPEN, CLOSE thủ công tại IPC | `cabinet.control` hoặc `inventory.move` | Có | Có | Có |
| Tài khoản, vai trò, nhật ký | `user.view`, `user.manage`, `role.manage`, `audit.view` | Có | Không | Không |

## Quy tắc

- Mỗi quyền có phạm vi `REAL`, `SIMULATION` hoặc `ALL`. IPC dùng REAL, IPCSIM dùng SIMULATION.
- Có thể tạo vai trò mới dựa trên nhóm Operator hoặc Storekeeper, nhưng không vượt quyền của nhóm đó. Không sửa được vai trò Admin.
- Storekeeper không có quyền điều khiển tủ. Ngoại lệ duy nhất là đóng giá sau nhập, xuất: tại Server chỉ với giao dịch do chính mình yêu cầu hoặc xác nhận (`close_after_operation`); tại IPC chỉ khi giá còn mở từ chính lệnh đó và chưa có lệnh nào sau nó (`finish_command`).
- Xác nhận kết quả hàng hóa tại IPC cần `inventory.move`. Server kiểm tra lại tài khoản và quyền tại lúc nhận bản tin.
- Yêu cầu nhập, xuất không được kèm `action`, `address` hoặc lệnh thô.
- Tạo, sửa, xóa tài khoản hoặc sửa vai trò cần nhập lại mật khẩu Admin. Không xóa được tài khoản đã có dữ liệu nghiệp vụ, không khóa được Admin hoạt động cuối cùng.
- Quyền mới có hiệu lực ngay ở Server. IPC nhận khi kết nối; đang mất kết nối thì dùng quyền cũ.
- Quyền không bỏ qua được khóa an toàn hoặc giới hạn của firmware. ESP32 không hỗ trợ VENTILATE và LIGHT.

Test: `Server.inventory.test_rbac`, `test_roles`, `test_accounts`; `tests/test_operator_rbac.py`; `tests/server_rbac_browser.cjs`, `tests/local_roles_browser.cjs`.
