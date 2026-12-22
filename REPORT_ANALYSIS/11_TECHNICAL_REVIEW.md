# Phản biện kỹ thuật

> **Tài liệu lịch sử.** Phát hiện ghi tại commit `fb0982e4`; một số mục có thể đã được xử lý. Đối chiếu với mã trước khi dùng. Hiện trạng: [bản đồ dự án](../docs/BAN_DO_DU_AN.md).

Khảo sát hệ thống ở revision nêu trong [tổng quan](00_PROJECT_OVERVIEW.md). Các phát hiện firmware trước V2 đã được thay bằng [tài liệu firmware hiện hành](../ESP32/README.md). Độ trễ I/O, quãng dừng, vùng IR và độ ổn định khi mất liên kết vẫn cần đo trên mô hình.

| Mức bằng chứng | Phát hiện và tác động | Hướng xử lý hoặc xác minh |
|---|---|---|
| Đã xác định | Hai tệp frontend IPCSIM và một script browser chưa merge. | Giải quyết xung đột theo quy trình riêng, dựng UI và kiểm lại các nhánh thao tác. |
| Nguy cơ | Direct stock có chặn reserved; `confirm_operation` và replay không áp đúng cùng guard cho mọi đường. [stock](../Server/inventory/stock.py#L95), [confirm](../Server/inventory/services.py#L383), [replay](../Server/inventory/offline.py#L34) | Quyết định invariant nghiệp vụ và dùng chung validator trong các transaction ghi kho. |
| Nguy cơ | Một đường ghi có thể xác nhận Operation `uncertain` bằng note; đây là quyết định nghiệp vụ có thể hợp lệ nhưng cần bằng chứng người vận hành. | Ràng buộc quy trình reconciliation và phân loại kết quả theo nguồn evidence. |
| Nguy cơ | UID guard ngăn phát lại mù nhưng crash sau khi thiết bị đã nhận và trước khi lưu sent vẫn tạo trạng thái không rõ; broker QoS 1 lặp. | Giữ intent, thống nhất evidence cho reconciliation; đo crash injection trước/sau Serial. |
| Nguy cơ | Grant ký không TTL, auth hash nằm trong projection edge, chữ ký grant không mã hóa SQLite; thu hồi có độ trễ khi tách mạng. [Grant](../Server/inventory/offline.py#L15) | Bảo vệ dữ liệu thiết bị, thiết kế vòng đời grant/rotation và chính sách khi hết quyền trong lúc chạy. |
| Nguy cơ | Journal lỗi đầu chặn revision và bản ghi tiếp theo. [SyncService](../ipc_core/sync_service.py#L45) | Kịch bản vận hành hỗ trợ giải quyết conflict có audit và chính sách giữ thứ tự. |
| Cần xác minh | Locking toàn Device ở writer có thể nghẽn khi số IPC tăng; SQLite test khác semantics PostgreSQL. | Chạy stress/DB integration ở backend triển khai. |

Không có sửa mã nguồn hoặc thay đổi hệ thống trong khảo sát.
