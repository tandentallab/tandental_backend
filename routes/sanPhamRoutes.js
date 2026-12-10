const express = require("express");
const router = express.Router();

const {
    createSanPham,
    getAllSanPham,
    updateSanPham,
    deleteSanPham,
} = require("../controllers/sanPhamController");

const { verifyToken, checkPermission } = require("../middleware/authMiddleware");
const taoQuanLyDanhMuc = require("../controllers/danhMucPhanLoaiController");
const SanPham = require("../models/SanPham");
const danhMuc = taoQuanLyDanhMuc(SanPham, {
    loaiTinh: ["Khác", "Răng", "Răng (không đếm)", "Bán hàm", "Hàm"],
    loaiSanPham: ["Cố định", "Miễn phí", "Tháo lắp"],
    nhomSanPham: ["Dịch vụ miễn phí", "Gia Công Sườn", "Mua giùm nha khoa", "Report Hợp Kim", "Report Toàn Sứ", "Tháo Lắp"],
});

router.get("/danh-muc", verifyToken, checkPermission, danhMuc.get);
router.post("/danh-muc/:truong", verifyToken, checkPermission, danhMuc.mutate);
router.put("/danh-muc/:truong", verifyToken, checkPermission, danhMuc.mutate);
router.delete("/danh-muc/:truong", verifyToken, checkPermission, danhMuc.mutate);


// Thêm và Lấy danh sách
router.post("/", verifyToken, checkPermission, createSanPham);
router.get("/", verifyToken, checkPermission, getAllSanPham);

// Sửa và Xóa cần truyền thêm ID trên URL (ví dụ: /api/sanpham/64a1b2c3...)
router.put("/:id", verifyToken, checkPermission, updateSanPham);
router.delete("/:id", verifyToken, checkPermission, deleteSanPham);

module.exports = router;