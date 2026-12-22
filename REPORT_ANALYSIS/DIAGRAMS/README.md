# Sơ đồ và ERD

> **Tài liệu lịch sử.** Các sơ đồ `firmware-*.mmd`, `safety.mmd`, `rack-state.mmd` mô tả nguyên mẫu trước firmware V2. Hiện trạng: [ESP32/README.md](../../ESP32/README.md) và [bản đồ dự án](../../docs/BAN_DO_DU_AN.md).

- [Kiến trúc tổng thể](system.mmd), [kiến trúc IPC](ipc.mmd), [vòng lặp firmware](firmware-loop.mmd), [thuật toán Master](firmware-control.mmd), [trạng thái rack](rack-state.mmd), [liên động](safety.mmd), [thứ tự lệnh](firmware-sequence.mmd).
- [ERD Server](server.dbml) và [ERD IPC](ipc.dbml). DBML ghi khóa/cột/index. Biểu thức check và partial unique được bảo tồn trong chú thích DDL. Cần áp migration nguồn khi dựng DB thực.
- Sơ đồ Server có sẵn ở [server_architecture_overview.md](../../docs/server_architecture_overview.md#4-sơ-đồ-tổng-quan-mermaid). Khi dùng, bổ sung sự khác nhau giữa 3 giá thực trong nguyên mẫu, 132 địa chỉ mô phỏng và mục tiêu 126.
- Giữ các biểu đồ [server_business_sequence_diagrams.md](../../docs/server_business_sequence_diagrams.md) cho xác thực, nhập/xuất, lệnh thiết bị, Revision và offline. Khi biên tập chú thích theo [MQTT](../04_MQTT_AND_SYNCHRONIZATION.md) để thể hiện PUBACK khác ACK ứng dụng, replay trước pull và tách xác nhận nghiệp vụ khỏi endpoint; biểu đồ [phân quyền](rbac.mmd) hỗ trợ đọc phạm vi.
- Sơ đồ firmware tại đây ghi lại nguyên mẫu trước V2. Xem [ESP32 hiện hành](../../ESP32/README.md) để đối chiếu cấu hình và giao thức.
