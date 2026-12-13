const INVOICE_DATE = "$ngayXuatHoaDon";
const INVOICE_AMOUNT = "$giaTriThanhToan";
const RECEIPT_DATE = { $ifNull: ["$ngayGhiNhanDoanhThu", "$ngayThu"] };
const RECEIPT_AMOUNT = "$soTienThu";
const ACTIVE_RECEIPT = { trangThai: { $ne: "Đã hủy" } };

module.exports = { INVOICE_DATE, INVOICE_AMOUNT, RECEIPT_DATE, RECEIPT_AMOUNT, ACTIVE_RECEIPT };
