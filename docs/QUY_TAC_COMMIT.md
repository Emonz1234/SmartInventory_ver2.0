# Quy định viết Git commit

## 1. Phân loại commit

- `feat`: Thêm chức năng mới.
- `fix`: Sửa lỗi.
- `docs`: Thêm hoặc cập nhật tài liệu.
- `chore`: Bảo trì, cập nhật cấu hình, dependency hoặc các công việc phụ trợ.

## 2. Cấu trúc commit message

Mỗi commit message có tổng cộng **2–3 dòng**, không chèn dòng trống:

- Dòng đầu: `<type>: <tóm tắt ngắn gọn thay đổi>`.
- 1–2 dòng tiếp theo: Nêu cụ thể phần đã thay đổi và mục đích hoặc kết quả.

Viết bằng tiếng Việt, rõ ràng và đúng với nội dung thay đổi thực tế. Không dùng mô tả chung chung như “update code”, “fix bug” hoặc “sửa một số lỗi”. Không đưa mật khẩu, token hoặc thông tin nhạy cảm vào commit message.

## 3. Phạm vi mỗi commit

Mỗi commit tập trung vào một mục đích. Tách các thay đổi không liên quan thành các commit riêng.

## 4. Ví dụ

### feat

```text
feat: Thêm trang quản lý token cho admin
Hiển thị token đầu vào, đầu ra và thời gian xử lý từng yêu cầu.
Bổ sung thông tin model và tool được sử dụng.
```

### fix

```text
fix: Sửa bố cục bộ lọc dữ liệu môi trường
Căn chỉnh các trường nhập và nút lọc trên cùng hàng.
Cho phép xuống hàng phù hợp khi màn hình nhỏ.
```

### docs

```text
docs: Cập nhật hướng dẫn chạy dự án
Bổ sung các bước khởi động server và IPC theo từng vai trò.
```

### chore

```text
chore: Cập nhật cấu hình Git ignore
Loại trừ file log và dữ liệu runtime khỏi các thay đổi được theo dõi mới.
```
