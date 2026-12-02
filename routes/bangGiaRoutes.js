const express = require("express");
const router = express.Router();

const {
  getAllBangGia,
  getBangGiaByNhaKhoa,
} = require("../controllers/bangGiaController");

const { verifyToken, checkPermission } = require("../middleware/authMiddleware");

/* ================= ROUTES ================= */

const rejectPriceEdit = (_req, res) =>
  res.status(403).json({
    success: false,
    message: "Bảng giá riêng chỉ được cập nhật từ CRM",
  });

// lấy tất cả bảng giá từ tất cả nha khoa
router.get("/", verifyToken, checkPermission, getAllBangGia);

// lấy bảng giá theo nha khoa
router.get("/nha-khoa/:nhaKhoaId", verifyToken, checkPermission, getBangGiaByNhaKhoa);

// Giá riêng được quản lý từ CRM, phần mềm lab chỉ cho phép xem.
router.post("/", verifyToken, checkPermission, rejectPriceEdit);

router.delete("/:id", verifyToken, checkPermission, rejectPriceEdit);
router.post("/apply-template", verifyToken, checkPermission, rejectPriceEdit);

module.exports = router;