# Quản lý Sale và đối soát doanh thu CRM

## Phân công và liên kết dữ liệu cũ

- Trong WebLab mở **Quản lý Sale → Phân công khách hàng**. Admin hoặc vai trò có quyền `/quan-ly-sale` được quản lý và xem đối soát. Quyền có trong màn hình cấu hình vai trò.
- Tìm nha khoa theo tên để chọn bản ghi WebLab, rồi đối chiếu với danh sách CRM và nhập đúng **mã khách hàng CRM** cho từng nha khoa. `maCrm` là ID liên kết cũ và chỉ hỗ trợ tra cứu. Hai trường có thể có giá trị khác nhau. Phần đối soát dùng đúng `crmCustomerCode`, phân biệt chữ hoa/thường và không suy ra từ tên hoặc `maCrm`.
- Chọn một hoặc nhiều nha khoa, nhập đúng **mã nhân viên CRM** và **ngày hiệu lực** rồi lưu. Giới hạn 200 nha khoa mỗi lần. Với dữ liệu lịch sử, nhập các mốc đã xác minh, kể cả mốc trước kỳ đầu tiên cần đối soát. Ngày hiệu lực tính từ 00:00 giờ Việt Nam. Mỗi nha khoa có tối đa một Sale tại một ngày hiệu lực. Một phân công mới không thay quyền ghi nhận của các ngày trước mốc đó.
- Mở **Đối soát doanh thu → Giao dịch cần đối soát** để tìm chứng từ thiếu mã hoặc Sale tại ngày ghi nhận. Dùng **Mở phân công** để xử lý nha khoa đã xác định. Nếu chứng từ không có nha khoa hợp lệ, kiểm tra và sửa chứng từ gốc theo quy trình kế toán. Nhãn thiếu Sale vẫn có thể xuất hiện cho phiếu thu dù không ảnh hưởng tới tổng hoa hồng.

## Nguồn và quy tắc kế toán

| Chỉ tiêu | Nguồn | Ngày ghi nhận |
| --- | --- | --- |
| Phát sinh | `HoaDon.giaTriThanhToan` sau chiết khấu, thuế và chi phí khác, cùng quy tắc báo cáo **Doanh thu tháng** | `HoaDon.ngayXuatHoaDon` |
| Đã thanh toán | `PhieuThu.soTienThu`, loại phiếu có trạng thái `Đã hủy` | `PhieuThu.ngayGhiNhanDoanhThu`, dùng `ngayThu` nếu trống |

Đơn hàng tự thân không phát sinh doanh thu trong báo cáo này. Hóa đơn đã xóa không xuất hiện. Báo cáo kế toán hiện cộng hóa đơn còn lưu, kể cả trạng thái **Lưu tạm**, nên API giữ cùng quy tắc. Mỗi chứng từ được đếm theo bản ghi nguồn, không nhân theo số dòng sản phẩm hoặc số hóa đơn trên một phiếu thu. Khoản thu từng phần và khoản thu của đơn kỳ trước được ghi vào ngày ghi nhận của từng phiếu. Điều chỉnh thể hiện qua số tiền hiện tại trên chứng từ. Chưa có nguồn hoàn tiền riêng trong báo cáo Doanh thu tháng, vì vậy API không suy diễn hoàn tiền từ đơn hàng hoặc phiếu chi.

Tổng tiền được làm tròn theo nha khoa như báo cáo kế toán. Khi một nha khoa đổi Sale trong kỳ, phân bổ phần làm tròn theo thứ tự ghi nhận để tổng đội khớp tổng khách hàng. Nếu tổng cần trả là số âm do điều chỉnh hoặc vượt giới hạn số nguyên an toàn, API trả HTTP 422. Báo cáo nội bộ giữ số có dấu để kế toán kiểm tra. Không làm tròn một khoản âm thành số 0 bằng cách chặn giá trị âm.

Số chứng từ có ràng buộc duy nhất trong dữ liệu nguồn. Nếu phát hiện nhiều bản ghi có cùng số chứng từ trong tập đang đối soát, API hạ `complete` để tránh chốt tự động. Cần xử lý tại chứng từ gốc. Không có đủ cơ sở để tự gộp hai phiếu có số khác nhau nhưng tình cờ giống số tiền và ngày.

## API đọc dữ liệu của CRM

Hai ngày được tính bao gồm ngày đầu và ngày cuối theo `Asia/Ho_Chi_Minh`. Trong ngày hiện tại chỉ đọc đến thời điểm yêu cầu. Khi có `createdAt`, các chứng từ được tạo sau thời điểm truy vấn không được tính. Chứng từ cũ thiếu `createdAt` dùng ngày ghi nhận. WebLab không chạy lịch gửi dữ liệu.

```sh
curl --fail-with-body -H "x-api-key: ${WEBLAB_CRM_API_KEY}" \
  "${WEBLAB_BASE_URL}/api/tich-hop/doanh-thu-sale?from=2026-12-25&through=2027-01-24"

curl --fail-with-body -H "x-api-key: ${WEBLAB_CRM_API_KEY}" \
  "${WEBLAB_BASE_URL}/api/tich-hop/doanh-thu-khach-hang?from=2027-01-01&through=2027-01-24"
```

- API Sale dùng **phát sinh** theo Sale có hiệu lực vào ngày xuất hóa đơn. Sale có phân công trong kỳ vẫn xuất hiện với 0 nếu không có phát sinh. `complete=true` khi ngày cuối đã qua và không có lỗi chứng từ hoặc doanh thu thiếu phân công. Lần gọi 19:00 ngày 24 vẫn là dữ liệu tạm tính. CRM có thể chốt khi gọi lại sau khi ngày 24 kết thúc, nếu `complete=true` và `unassignedRevenueVnd=0`.
- API khách hàng tổng hợp theo `crmCustomerCode`. `complete=true` cho kỳ kết thúc không muộn hơn hôm nay khi mọi chứng từ đều xác định được mã khách duy nhất và không có lỗi chứng từ. Nếu kỳ bao gồm hôm nay, đây là tập dữ liệu đầy đủ **tại thời điểm truy vấn**, không phải số chốt cuối ngày. Thiếu phân công Sale không làm mất dữ liệu khách đã có mã.
- Yêu cầu ngày sai trả HTTP 400, thiếu hoặc sai khoá trả HTTP 401. CRM dùng khoá tích hợp hiện có và chủ động gọi vào 19:00. Các API không ghi dữ liệu hoặc thay đổi hoa hồng.

## Triển khai

Không có migration chuyển đổi bản ghi. Tạo lịch sử và gán mã cũ qua giao diện, theo dữ liệu đã xác minh. Các trường mới tương thích với bản ghi hiện có. Thao tác phân công hàng loạt dùng MongoDB transaction, cần replica set như các thao tác kế toán hiện có.

Model khai báo chỉ mục duy nhất cho `crmCustomerCode`. Nếu môi trường tắt tạo chỉ mục tự động, DBA có thể tạo chỉ mục sau khi kiểm tra mã bị trùng, trước khi mở chức năng phân công. Chỉ chạy khi đã được cho phép trên môi trường đích.

```sh
mongosh "$WEBLAB_MONGO_URI" --eval 'db.nhakhoas.createIndex({crmCustomerCode:1},{unique:true,partialFilterExpression:{crmCustomerCode:{$type:"string"}}})'
```

Kiểm thử backend bằng `node --test test/saleRevenue.test.js` trong thư mục backend. Các test dùng dữ liệu giả và không kết nối MongoDB hoặc CRM.

## API cho doanh số dự kiến và doanh thu đã chốt

Hai API trả toàn bộ lũy kế của khoảng ngày, gồm hai ngày đầu và cuối theo giờ Việt Nam. Với ngày hiện tại, giới hạn theo thời điểm gọi và bỏ qua chứng từ tạo sau thời điểm đó. CRM chủ động gọi lúc 19:00.

```sh
curl --fail-with-body -H "x-api-key: ${WEBLAB_CRM_API_KEY}" \
  "${WEBLAB_BASE_URL}/api/tich-hop/san-pham-don-hang?from=2026-12-01&through=2026-12-15"

curl --fail-with-body -H "x-api-key: ${WEBLAB_CRM_API_KEY}" \
  "${WEBLAB_BASE_URL}/api/tich-hop/doanh-thu-da-chot?from=2026-11-01&through=2026-11-30"
```

- **Sản phẩm đơn hàng:** dùng ngày nhận đơn. Chỉ đếm `soLuong` của dòng loại **Mới**, gồm cả đơn đã và chưa xuất hóa đơn. Đơn hủy hoặc đã xóa bị loại. Tên sản phẩm lấy từ danh mục, gộp theo NFC, khoảng trắng và chữ hoa/thường. CRM áp giá riêng và tính ngưỡng KPI.
- **Doanh thu đã chốt:** phát sinh dùng `HoaDon.giaTriThanhToan` theo ngày xuất và chỉ nhận hóa đơn ở một trong ba trạng thái **Chưa thanh toán**, **Thanh toán một phần**, **Đã thanh toán**. Thực thu dùng `PhieuThu.soTienThu` của phiếu chưa hủy, theo ngày ghi nhận doanh thu hoặc ngày thu nếu thiếu ngày ghi nhận. Mỗi phiếu tính một lần dù phân bổ cho nhiều hóa đơn. Nha khoa chỉ có phiếu thu hoặc chỉ có hóa đơn vẫn xuất hiện. Hai chỉ tiêu được cộng rồi làm tròn riêng theo nha khoa.
- **Liên kết:** trả `crmCustomerCode` và/hoặc `crmId` lấy từ `NhaKhoa.maCrm`. WebLab phát hiện thiếu, sai định dạng hay trùng mã trong dữ liệu của mình. CRM đối chiếu lần cuối khi cả hai mã có mặt, vì CRM quản lý cặp mã và ID gốc. Không cần cấu hình phân Sale trên WebLab cho hai API này.
- **Dữ liệu lỗi:** trả `complete=false`, không đưa nha khoa có lỗi vào tập kết quả, và ghi log nội bộ theo nhóm lỗi với tối đa 5 ID bản ghi mẫu mỗi nhóm. Trường hợp không có phát sinh hợp lệ để đọc và không có lỗi trả `customers: []` với `complete=true`. Tổng tiền âm hoặc vượt giới hạn số nguyên làm tập dữ liệu không đầy đủ. CRM bỏ qua toàn bộ phản hồi chưa đầy đủ.

Hai API này không yêu cầu migration, cron hay thay đổi khóa. Triển khai bản backend chứa hai route rồi dùng các lệnh trên để kiểm tra trên môi trường thử nghiệm. Chạy `node --test test/saleRevenue.test.js test/crmCustomerRevenue.test.js` trong thư mục backend để kiểm thử cả API cũ và mới với mock.
