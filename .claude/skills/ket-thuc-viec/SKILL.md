---
name: ket-thuc-viec
description: Kết thúc một việc - chạy kiểm tra, xem lại diff, ghi nhật ký, cập nhật bản đồ dự án và commit theo docs/QUY_TAC_COMMIT.md. Không push.
disable-model-invocation: true
---

# Kết thúc một việc

Tham số (nếu có) là số hoặc tên việc: $ARGUMENTS

1. **Kiểm tra.** Làm theo skill `kiem-tra` cho phần vừa sửa. Có lỗi mới thì dừng, báo lỗi, không commit.
2. **Xem lại diff.** Chạy `git status --short`, `git diff --stat`, `git diff`. Kiểm tra:
   - Mỗi thay đổi đều thuộc việc này; không có mã gỡ lỗi, file tạm hoặc dấu xung đột.
   - Không có mật khẩu, token, `.env`, địa chỉ máy hoặc thông tin cá nhân.
   - `AutomaticMovementEnabled` và chân GPIO không đổi, trừ khi việc này yêu cầu rõ.
   - Có sửa `Server/` thì liệt kê file và lý do trong báo cáo cuối.
3. **Cập nhật tài liệu.** Nếu đổi luồng lệnh, trạng thái, bản tin MQTT hoặc khung Serial thì sửa `docs/BAN_DO_DU_AN.md` cho khớp. Sửa `docs/TRANG_THAI.md`: bỏ lỗi đã sửa, thêm lỗi mới và quyết định mới. Đổi nguyên tắc, bảng dữ liệu hoặc thông số thì sửa `docs/THIET_KE.md`. Nếu một test ở bảng kết quả nền đã đạt thì bỏ khỏi bảng trong skill `kiem-tra`.
4. **Commit.** Theo `docs/QUY_TAC_COMMIT.md`. Thêm từng file bằng tên, không dùng `git add -A`. Tách commit nếu có nhiều mục đích. Không push.
5. **Ghi nhật ký.** Thêm một mục vào cuối `NHAT_KY_MA.local.md`. File này chỉ dùng trên máy, không commit; kiểm tra bằng `git check-ignore NHAT_KY_MA.local.md`. Chỉ ghi những gì đã chạy thật:

   ```markdown
   ## Việc <số>: <tên> — <ngày>
   - Commit: <mã>
   - File đã sửa:
   - Hành vi mới (1–3 câu, dùng được cho báo cáo):
   - Test đã chạy và kết quả:
   - Mục báo cáo bị ảnh hưởng:
   - Còn hạn chế:
   ```

6. **Báo cáo ngắn.** Kết quả, mã commit, test đã chạy, phần chưa kiểm chứng và việc cần người yêu cầu quyết định.
