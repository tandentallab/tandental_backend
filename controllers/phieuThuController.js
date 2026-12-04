const PhieuThu = require("../models/PhieuThu");
const HoaDon = require("../models/HoaDon");
const mongoose = require("mongoose");

// Danh sách chỉ trả các field bảng/xuất Excel cần. Chi tiết hóa đơn được
// lazy-load qua GET /phieu-thu/:id khi người dùng mở một phiếu.
const LIST_FIELDS = {
  soPhieuThu: 1,
  nhaKhoa: 1,
  ngayThu: 1,
  soTienThu: 1,
  duocKhauTru: 1,
  conThua: 1,
  noiDung: 1,
  phuongThucThanhToan: 1,
  createdAt: 1,
  soLuongHoaDon: { $size: { $ifNull: ["$danhSachHoaDon", []] } },
  nhaKhoaInfo: 1,
  nguoiTaoInfo: 1,
};

const NHA_KHOA_LIST_FIELDS = { hoVaTen: 1, tenGiaoDich: 1 };

/* ================= LẤY DANH SÁCH PHIẾU THU ================= */
exports.getAllPhieuThu = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;
    const { search, nhaKhoaId, dateFrom, dateTo } = req.query;
    const hasSearch = Boolean(search?.trim());
    const baseMatch = {};

    const pipeline = [];

    // Date range filter
    if (dateFrom || dateTo) {
      const dateMatch = {};
      if (dateFrom) dateMatch.$gte = new Date(dateFrom);
      if (dateTo) dateMatch.$lte = new Date(dateTo);
      baseMatch.ngayThu = dateMatch;
    }

    if (Object.keys(baseMatch).length > 0) pipeline.push({ $match: baseMatch });

    // Không cần lookup toàn bộ collection khi không tìm kiếm/lọc theo nha khoa.
    // Chỉ lấy 20 phiếu cần hiển thị trước, sau đó mới enrich dữ liệu liên quan.
    const canPaginateBeforeLookups = !nhaKhoaId && !hasSearch;
    if (canPaginateBeforeLookups) {
      pipeline.push({ $sort: { createdAt: -1 } }, { $skip: skip }, { $limit: limit });
    }

    pipeline.push(
      // 1. Ưu tiên: lookup trực tiếp từ trường nhaKhoa
      {
        $lookup: {
          from: "nhakhoas",
          localField: "nhaKhoa",
          foreignField: "_id",
          pipeline: [{ $project: NHA_KHOA_LIST_FIELDS }],
          as: "nhaKhoaDirect",
        },
      },
      // 2. Dự phòng cho phiếu thu cũ chưa có nhaKhoa: chỉ đọc field nhaKhoa của hóa đơn đầu tiên
      {
        $lookup: {
          from: "hoadons",
          let: {
            hdId: {
              $cond: [
                { $gt: [{ $size: "$nhaKhoaDirect" }, 0] },
                null,
                { $arrayElemAt: [{ $ifNull: ["$danhSachHoaDon.hoaDon", []] }, 0] },
              ],
            },
          },
          pipeline: [
            { $match: { $expr: { $eq: ["$_id", "$$hdId"] } } },
            { $project: { nhaKhoa: 1 } },
            {
              $lookup: {
                from: "nhakhoas",
                localField: "nhaKhoa",
                foreignField: "_id",
                pipeline: [{ $project: NHA_KHOA_LIST_FIELDS }],
                as: "nk",
              },
            },
            { $unwind: "$nk" },
            { $replaceRoot: { newRoot: "$nk" } },
          ],
          as: "nhaKhoaFallback",
        },
      },
      {
        $addFields: {
          nhaKhoaInfo: {
            $ifNull: [{ $arrayElemAt: ["$nhaKhoaDirect", 0] }, { $arrayElemAt: ["$nhaKhoaFallback", 0] }],
          },
        },
      },
      { $project: { nhaKhoaDirect: 0, nhaKhoaFallback: 0 } }
    );

    // NhaKhoa filter
    if (nhaKhoaId) {
      pipeline.push({ $match: { "nhaKhoaInfo._id": new mongoose.Types.ObjectId(nhaKhoaId) } });
    }

    pipeline.push(
      {
        $lookup: {
          from: "staffs",
          localField: "nguoiTao",
          foreignField: "_id",
          pipeline: [{ $project: { HoTenNV: 1, hoVaTen: 1 } }], // không trả Password ra client
          as: "nguoiTaoInfo",
        },
      },
      { $unwind: { path: "$nguoiTaoInfo", preserveNullAndEmptyArrays: true } },
    );

    if (hasSearch) {
      const keyword = search.trim();
      pipeline.push({
        $match: {
          $or: [
            { soPhieuThu: { $regex: keyword, $options: "i" } },
            { "nhaKhoaInfo.hoVaTen": { $regex: keyword, $options: "i" } },
          ],
        },
      });
    }

    if (!canPaginateBeforeLookups) pipeline.push({ $sort: { createdAt: -1 } });

    const countPipeline = [...pipeline, { $count: "total" }];
    const dataPipeline = [
      ...pipeline,
      ...(canPaginateBeforeLookups ? [] : [{ $skip: skip }, { $limit: limit }]),
      { $project: LIST_FIELDS },
    ];

    const [total, data] = await Promise.all([
      canPaginateBeforeLookups
        ? PhieuThu.countDocuments(baseMatch)
        : PhieuThu.aggregate(countPipeline).then((result) => result[0]?.total || 0),
      PhieuThu.aggregate(dataPipeline),
    ]);

    res.json({
      success: true,
      total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      data,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/* ================= TẠO PHIẾU THU (TÔN TRỌNG PHÂN BỔ THỰC TẾ) ================= */
exports.createPhieuThu = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let phieuThuOutput;

    await session.withTransaction(async () => {
      // 🔥 BƯỚC 1: Bốc thêm mảng danhSachHoaDon do Frontend phân bổ gửi lên
      const { nhaKhoaId, soTienThu, ngayThu, noiDung, phuongThucThanhToan, danhSachHoaDon, ngayGhiNhanDoanhThu } = req.body;

      if (!nhaKhoaId || !soTienThu || Number(soTienThu) <= 0) {
        throw new Error("Thông tin thanh toán không hợp lệ");
      }

      if (!danhSachHoaDon || !danhSachHoaDon.length) {
        throw new Error("Danh sách hóa đơn phân bổ thanh toán không được trống");
      }

      let tongTienThuThucTe = Number(soTienThu);
      const danhSachLuu = [];

      const nhaKhoa = await mongoose.model("NhaKhoa").findById(nhaKhoaId).session(session);
      if (!nhaKhoa) throw new Error("Không tìm thấy Nha khoa");

      // 🔥 BƯỚC 2: DUYỆT THEO MẢNG PHÂN BỔ THỰC TẾ
      for (const item of danhSachHoaDon) {
        const hdId = item.hoaDon;
        const tienTraChoHdNay = Number(item.soTienThanhToan || 0);

        if (tienTraChoHdNay <= 0) continue;

        const hd = await mongoose.model("HoaDon").findById(hdId).session(session);
        if (!hd) {
          throw new Error(`Không tìm thấy hóa đơn có ID: ${hdId}`);
        }

        const snapshotGiaTri = hd.giaTriThanhToan || 0;
        const snapshotDaTTruoc = hd.daThanhToan || 0;
        const snapshotConLaiTruoc = hd.conLai || 0;

        hd.daThanhToan += tienTraChoHdNay;
        hd.conLai = Math.max(0, hd.giaTriThanhToan - hd.daThanhToan);

        if (hd.conLai <= 0) hd.trangThai = "Đã thanh toán";
        else if (hd.daThanhToan > 0) hd.trangThai = "Thanh toán một phần";

        if (hd.congNoCuoiKy !== undefined) {
          hd.congNoCuoiKy = Math.max(0, (hd.congNoCuoiKy || 0) - tienTraChoHdNay);
        }

        await hd.save({ session });

        danhSachLuu.push({
          hoaDon: hd._id,
          soTienThanhToan: tienTraChoHdNay,
          giaTriHoaDon: snapshotGiaTri,
          daTTruocLanNay: snapshotDaTTruoc,
          conLaiTruocLanNay: snapshotConLaiTruoc,
        });
      }

      const tongKhauTruThucTe = danhSachLuu.reduce((sum, x) => sum + x.soTienThanhToan, 0);
      const conThua = Math.max(0, tongTienThuThucTe - tongKhauTruThucTe);

      // ================= TẠO MÃ PHIẾU THU TỰ ĐỘNG TĂNG =================
      const ngayThuDate = new Date(ngayThu || Date.now());
      const yy = String(ngayThuDate.getFullYear()).slice(-2);
      const mm = String(ngayThuDate.getMonth() + 1).padStart(2, "0");
      const prefix = `PT${yy}${mm}`; // Chữ PT thay cho TAN để phân biệt với hóa đơn

      // Tìm phiếu thu mới nhất trong tháng hiện tại
      const lastPhieuThu = await mongoose.model("PhieuThu").findOne(
        { soPhieuThu: new RegExp(`^${prefix}`) },
        { soPhieuThu: 1 }
      ).sort({ soPhieuThu: -1 }).session(session);

      let nextNumber = 1;
      if (lastPhieuThu && lastPhieuThu.soPhieuThu) {
        // Cắt lấy 4 số cuối cùng và cộng thêm 1
        const lastNumber = parseInt(lastPhieuThu.soPhieuThu.slice(-4), 10);
        if (!isNaN(lastNumber)) {
          nextNumber = lastNumber + 1;
        }
      }

      // Ép thành chuỗi 4 chữ số (VD: 1 -> 0001, 15 -> 0015)
      const sttStr = nextNumber.toString().padStart(4, "0");
      const soPhieuThu = `${prefix}${sttStr}`;
      // =================================================================

      const newPhieuThu = new (mongoose.model("PhieuThu"))({
        soPhieuThu,
        nhaKhoa: nhaKhoaId,
        danhSachHoaDon: danhSachLuu,
        nguoiTao: req.user?.id || req.user?._id || undefined,
        ngayThu: ngayThuDate,
        ngayGhiNhanDoanhThu: ngayGhiNhanDoanhThu ? new Date(ngayGhiNhanDoanhThu) : undefined,
        soTienThu: tongTienThuThucTe,
        duocKhauTru: tongKhauTruThucTe,
        conThua: conThua,
        noiDung,
        phuongThucThanhToan,
      });

      await newPhieuThu.save({ session });
      phieuThuOutput = newPhieuThu;
    });

    res.json({ success: true, data: phieuThuOutput });
  } catch (err) {
    console.error("🚨 CHI TIẾT LỖI TẠO PHIẾU THU:", err);
    res.status(500).json({ success: false, message: err.message });
  } finally {
    session.endSession();
  }
};

exports.updatePhieuThu = async (req, res) => {
  const session = await mongoose.startSession();
  try {
    let updatedPhieu;
    await session.withTransaction(async () => {
      const { id } = req.params;
      const { ngayThu, phuongThucThanhToan, noiDung, danhSachHoaDon, ngayGhiNhanDoanhThu } = req.body;

      const phieuThu = await PhieuThu.findById(id).session(session);
      if (!phieuThu) throw new Error("Không tìm thấy phiếu thu");

      // Lưu lại danh sách cũ TRƯỚC KHI sửa để dùng cho recalculate
      const oldDanhSachHoaDon = phieuThu.danhSachHoaDon.map(x => ({
        hoaDon: x.hoaDon.toString(),
        soTienThanhToan: x.soTienThanhToan,
      }));

      // 1. Cập nhật các thông tin cơ bản
      if (ngayThu !== undefined) phieuThu.ngayThu = ngayThu;
      if (phuongThucThanhToan !== undefined) phieuThu.phuongThucThanhToan = phuongThucThanhToan;
      if (noiDung !== undefined) phieuThu.noiDung = noiDung;

      if (ngayGhiNhanDoanhThu !== undefined) {
        phieuThu.ngayGhiNhanDoanhThu = ngayGhiNhanDoanhThu ? new Date(ngayGhiNhanDoanhThu) : null;
      }

      // 2. Kế toán phân bổ lại tiền cho từng hóa đơn
      if (danhSachHoaDon && Array.isArray(danhSachHoaDon)) {

        // BƯỚC A: HOÀN TÁC TOÀN BỘ TIỀN CỦA PHIẾU THU CŨ
        for (const item of phieuThu.danhSachHoaDon) {
          const hd = await HoaDon.findById(item.hoaDon).session(session);
          if (hd) {
            hd.daThanhToan = Math.max(0, (hd.daThanhToan || 0) - (item.soTienThanhToan || 0));
            hd.conLai = Math.round((hd.giaTriThanhToan || 0) - hd.daThanhToan);

            if (hd.conLai <= 0) hd.trangThai = "Đã thanh toán";
            else if (hd.daThanhToan > 0) hd.trangThai = "Thanh toán một phần";
            else hd.trangThai = "Chưa thanh toán";

            await hd.save({ session });
          }
        }

        // BƯỚC B: ÁP DỤNG MỨC TIỀN MỚI CHO TỪNG HÓA ĐƠN
        let newTotal = 0;
        const danhSachLuuMoi = [];

        for (const item of danhSachHoaDon) {
          const hdId = item.hoaDon;
          const tienTra = Number(item.soTienThanhToan || 0);

          if (tienTra <= 0) continue;

          const hd = await HoaDon.findById(hdId).session(session);
          if (!hd) throw new Error(`Không tìm thấy hóa đơn: ${hdId}`);

          if (tienTra > hd.conLai) {
            throw new Error(`Hóa đơn ${hd.soHoaDon} chỉ còn nợ ${hd.conLai}, bạn không thể thanh toán ${tienTra}.`);
          }

          const snapshotGiaTri = hd.giaTriThanhToan || 0;
          const snapshotConLaiTruoc = hd.conLai || 0;

          hd.daThanhToan += tienTra;
          hd.conLai = Math.max(0, hd.giaTriThanhToan - hd.daThanhToan);

          if (hd.conLai <= 0) hd.trangThai = "Đã thanh toán";
          else if (hd.daThanhToan > 0) hd.trangThai = "Thanh toán một phần";

          await hd.save({ session });

          newTotal += tienTra;
          danhSachLuuMoi.push({
            hoaDon: hd._id,
            soTienThanhToan: tienTra,
            giaTriHoaDon: snapshotGiaTri,
            daTTruocLanNay: 0,         // tạm, sẽ được ghi đúng ở Bước D
            conLaiTruocLanNay: snapshotConLaiTruoc,
          });
        }

        // BƯỚC C: CHỐT TỔNG PHIẾU THU
        phieuThu.danhSachHoaDon = danhSachLuuMoi;
        phieuThu.soTienThu = newTotal;
        phieuThu.duocKhauTru = newTotal;
        phieuThu.conThua = 0;
      }

      // Save phieuThu TRƯỚC — để ngayThu mới được ghi vào DB
      // Bước D mới sort đúng thứ tự được
      await phieuThu.save({ session });

      // BƯỚC D: RECALCULATE daTTruocLanNay THEO THỨ TỰ NGÀY MỚI
      const affectedHoaDonIds = [
        ...new Set([
          ...oldDanhSachHoaDon.map(x => x.hoaDon),
          ...(danhSachHoaDon || []).map(x => x.hoaDon.toString()),
        ])
      ];

      for (const hdId of affectedHoaDonIds) {
        const allPT = await PhieuThu.find({
          "danhSachHoaDon.hoaDon": hdId
        }).sort({ ngayThu: 1 }).session(session);

        let cumulative = 0;
        for (const pt of allPT) {
          const item = pt.danhSachHoaDon.find(
            x => x.hoaDon.toString() === hdId
          );
          if (!item) continue;

          item.daTTruocLanNay = cumulative;
          item.conLaiTruocLanNay = Math.max(0, item.giaTriHoaDon - cumulative);
          cumulative += item.soTienThanhToan;

          pt.markModified("danhSachHoaDon");
          await pt.save({ session });
        }
      }

      updatedPhieu = await PhieuThu.findById(phieuThu._id).session(session);
    });

    res.json({ success: true, data: updatedPhieu });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  } finally {
    session.endSession();
  }
};
/* ================= LẤY CHI TIẾT PHIẾU THU ================= */
exports.getPhieuThuById = async (req, res) => {
  try {
    const { id } = req.params;

    const NHA_KHOA_DETAIL = "hoVaTen tenGiaoDich soDienThoai email moTa diaChiCuThe quanHuyen tinh quocGia";

    const phieuThu = await PhieuThu.findById(id)
      .populate("nhaKhoa", NHA_KHOA_DETAIL)
      .populate({
        path: "danhSachHoaDon.hoaDon",
        select: "soHoaDon ngayXuatHoaDon createdAt nhaKhoa giaTriThanhToan daThanhToan conLai trangThai",
      })
      .populate("nguoiTao", "hoVaTen HoTenNV")
      .lean();

    if (!phieuThu) {
      return res.status(404).json({ success: false, message: "Không tìm thấy phiếu thu" });
    }

    // Chỉ truy vấn nha khoa riêng cho phiếu cũ chưa lưu trực tiếp nhaKhoa.
    const nhaKhoaInfo =
      phieuThu.nhaKhoa ||
      (phieuThu.danhSachHoaDon?.[0]?.hoaDon?.nhaKhoa
        ? await mongoose.model("NhaKhoa")
            .findById(phieuThu.danhSachHoaDon[0].hoaDon.nhaKhoa)
            .select(NHA_KHOA_DETAIL)
            .lean()
        : null);

    res.json({
      success: true,
      data: {
        ...phieuThu,
        nhaKhoa: phieuThu.nhaKhoa?._id || phieuThu.nhaKhoa,
        nhaKhoaInfo,
        nguoiTaoInfo: phieuThu.nguoiTao || null,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// exports.getPhieuThuByHoaDon = async (req, res) => {
//   try {
//     const { hoaDonId } = req.params;

//     const data = await PhieuThu.find({ hoaDon: hoaDonId })
//       .populate("nhaKhoa")
//       .sort({ ngayThu: -1 });

//     res.json(data);
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// };

// exports.deletePhieuThu = async (req, res) => {
//   try {
//     const { id } = req.params;

//     const phieu = await PhieuThu.findById(id);
//     if (!phieu) {
//       return res.status(404).json({ message: "Không tìm thấy phiếu thu" });
//     }

//     const hd = await HoaDon.findById(phieu.hoaDon);

//     const tongHoanTac = phieu.soTienThu + phieu.duocKhauTru;

//     // 🔥 rollback hóa đơn
//     hd.daThanhToan -= tongHoanTac;
//     if (hd.daThanhToan < 0) hd.daThanhToan = 0;

//     hd.conLai += tongHoanTac;

//     if (hd.daThanhToan === 0) {
//       hd.trangThai = "Chưa thanh toán";
//     } else if (hd.daThanhToan < hd.thanhTien) {
//       hd.trangThai = "Thanh toán một phần";
//     } else {
//       hd.trangThai = "Đã thanh toán";
//     }

//     await hd.save();

//     await phieu.deleteOne();

//     res.json({
//       success: true,
//       message: "Xóa phiếu thu thành công",
//     });
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// };


// ================= LẤY PHIẾU THU THEO HÓA ĐƠN ID =================
exports.getPhieuThuByHoaDonId = async (
  req,
  res
) => {
  try {
    const { hoaDonId } = req.params;

    // validate ObjectId
    if (
      !mongoose.Types.ObjectId.isValid(
        hoaDonId
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Hoa đơn ID không hợp lệ",
      });
    }

    // tìm phiếu thu có chứa hóa đơn
    const danhSachPhieuThu =
      await PhieuThu.find({
        "danhSachHoaDon.hoaDon":
          hoaDonId,
      })
        .populate({
          path: "danhSachHoaDon.hoaDon",
          select:
            "soHoaDon thanhTien daThanhToan conLai trangThai",
        })
        .populate(
          "nguoiTao",
          "hoVaTen email"
        )
        .sort({
          ngayThu: -1,
        });

    res.json({
      success: true,
      count:
        danhSachPhieuThu.length,
      data: danhSachPhieuThu,
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};