const mongoose = require("mongoose");
const PhieuMuonVatLieu = require("../models/PhieuMuonVatLieu");
const SanPham = require("../models/SanPham");
const VatLieu = require("../models/VatLieu");
const NhaKhoa = require("../models/NhaKhoa");

class LoiPhuKienImplant extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

function timPhieuImplant(donHang) {
    return PhieuMuonVatLieu.findOne({ donHang, trangThaiTra: "Chưa trả" });
}

async function docPhieuImplant(donHang) {
    const phieu = await timPhieuImplant(donHang)
        .populate("danhSachVatLieu.vatLieu", "tenVatLieu donViTinh")
        .lean();
    if (!phieu) return null;
    return {
        id: phieu._id,
        version: phieu.__v ?? 0,
        items: phieu.danhSachVatLieu.map(({ vatLieu, soLuong, moTa }) => ({
            vatLieu: vatLieu?._id,
            tenVatLieu: vatLieu?.tenVatLieu || moTa,
            donViTinh: vatLieu?.donViTinh || "",
            soLuong,
        })),
    };
}

async function coSanPhamImplant(danhSachSanPham, session) {
    const ids = danhSachSanPham.map((dong) => dong.sanPham).filter(Boolean);
    return Boolean(await SanPham.exists({ _id: { $in: ids }, laSanPhamImplant: true }).session(session));
}

function docSoLuong(items) {
    if (!Array.isArray(items)) throw new LoiPhuKienImplant("Danh sách phụ kiện implant không hợp lệ.");
    const quantities = new Map();
    for (const item of items) {
        const { vatLieu, soLuong } = item || {};
        if (!mongoose.isObjectIdOrHexString(vatLieu) || !Number.isSafeInteger(soLuong) || soLuong < 1) {
            throw new LoiPhuKienImplant("Phụ kiện implant phải có vật liệu hợp lệ và số lượng nguyên lớn hơn 0.");
        }
        const id = String(vatLieu).toLowerCase();
        if (quantities.has(id)) throw new LoiPhuKienImplant("Phụ kiện implant bị trùng.");
        quantities.set(id, soLuong);
    }
    return quantities;
}

async function capNhatTonKho(truoc, sau, session) {
    const danhSachVatLieu = [];
    for (const id of new Set([...sau.keys(), ...truoc.keys()])) {
        const soLuong = sau.get(id) || 0;
        const chenhLech = soLuong - (truoc.get(id) || 0);
        const vatLieu = await VatLieu.findById(id).select("tenVatLieu soLuong laPhuKienImplant").session(session);
        if (!vatLieu) throw new LoiPhuKienImplant("Không tìm thấy vật liệu của phiếu implant.", 409);
        if (chenhLech > 0 && !vatLieu.laPhuKienImplant) {
            throw new LoiPhuKienImplant(`“${vatLieu.tenVatLieu}” không còn được đánh dấu là phụ kiện implant.`, 409);
        }
        if (chenhLech > 0 && vatLieu.soLuong < chenhLech) {
            throw new LoiPhuKienImplant(`“${vatLieu.tenVatLieu}” không đủ tồn kho (còn ${vatLieu.soLuong}).`, 409);
        }
        if (chenhLech) {
            await VatLieu.updateOne({ _id: id }, { $inc: { soLuong: -chenhLech } }, { session });
        }
        if (soLuong) danhSachVatLieu.push({ vatLieu: id, soLuong, moTa: vatLieu.tenVatLieu });
    }
    return danhSachVatLieu;
}

async function traPhieuImplant(phieu, session) {
    if (phieu.trangThaiTra === "Đã trả") return phieu;
    await capNhatTonKho(docSoLuong(phieu.danhSachVatLieu), new Map(), session);
    phieu.trangThaiTra = "Đã trả";
    phieu.ngayCapNhat = new Date();
    phieu.increment();
    await phieu.save({ session });
    return phieu;
}

function moTaThayDoiPhuKienImplant(truoc, sau) {
    const cu = new Map(truoc.map((item) => [String(item.vatLieu), item]));
    const moi = new Map(sau.map((item) => [String(item.vatLieu), item]));
    const changes = [];
    for (const [id, item] of moi) {
        const previous = cu.get(id);
        const ten = item.moTa || previous?.moTa || id;
        if (!previous) {
            changes.push(`Thêm phụ kiện implant "${ten}" (SL: ${item.soLuong})`);
        } else if (previous.soLuong !== item.soLuong) {
            changes.push(`Phụ kiện implant "${ten}" - Số lượng: ${previous.soLuong} → ${item.soLuong}`);
        }
    }
    for (const [id, item] of cu) {
        if (!moi.has(id)) {
            changes.push(`Xóa phụ kiện implant "${item.moTa || id}" (hoàn kho SL: ${item.soLuong})`);
        }
    }
    return changes;
}

async function dongBoPhieuImplant({ donHang, donHangCu, thayDoi, nhanVien, session }) {
    if (thayDoi !== undefined && (!thayDoi || typeof thayDoi !== "object" || Array.isArray(thayDoi))) {
        throw new LoiPhuKienImplant("Thông tin phụ kiện implant không hợp lệ.");
    }
    const phieu = await timPhieuImplant(donHang._id).session(session);
    if (!phieu && !thayDoi) return;

    if (thayDoi && (
        (thayDoi.id ?? null) !== (phieu ? String(phieu._id) : null) ||
        (phieu && thayDoi.version !== (phieu.__v ?? 0))
    )) {
        throw new LoiPhuKienImplant("Phiếu phụ kiện implant đã thay đổi. Vui lòng mở lại đơn hàng trước khi lưu.", 409);
    }

    const coImplant = await coSanPhamImplant(donHang.danhSachSanPham, session);
    if (phieu && !coImplant) {
        const daCoImplant = await coSanPhamImplant(donHangCu.danhSachSanPham, session);
        if (daCoImplant && !["giu", "tra"].includes(thayDoi?.xuLy)) {
            throw new LoiPhuKienImplant("Hãy chọn giữ phụ kiện implant đang cho mượn hoặc xóa và hoàn kho.", 409);
        }
        if (thayDoi?.xuLy === "tra") {
            await traPhieuImplant(phieu, session);
            return moTaThayDoiPhuKienImplant(phieu.danhSachVatLieu, []);
        }
        if (thayDoi?.items !== undefined && thayDoi.xuLy !== "giu") {
            throw new LoiPhuKienImplant("Chỉ đơn hàng có sản phẩm implant mới được điều chỉnh phụ kiện implant.");
        }
    }

    if (phieu && String(donHangCu.nhaKhoa) !== String(donHang.nhaKhoa)) {
        throw new LoiPhuKienImplant("Hãy trả phụ kiện implant đang cho mượn trước khi đổi nha khoa.", 409);
    }
    if (!thayDoi || thayDoi.xuLy === "giu") return;

    const sau = docSoLuong(thayDoi.items);
    if (sau.size && !coImplant) throw new LoiPhuKienImplant("Đơn hàng cần có sản phẩm implant để chọn phụ kiện implant.");
    if (!sau.size && phieu) {
        await traPhieuImplant(phieu, session);
        return moTaThayDoiPhuKienImplant(phieu.danhSachVatLieu, []);
    }
    if (!sau.size) return;

    const truoc = phieu ? docSoLuong(phieu.danhSachVatLieu) : new Map();
    const danhSachVatLieu = await capNhatTonKho(truoc, sau, session);
    const changes = moTaThayDoiPhuKienImplant(phieu?.danhSachVatLieu || [], danhSachVatLieu);
    if (phieu) {
        phieu.danhSachVatLieu = danhSachVatLieu;
        phieu.ngayCapNhat = new Date();
        phieu.increment();
        await phieu.save({ session });
        return changes;
    }

    const nhaKhoa = await NhaKhoa.findById(donHang.nhaKhoa).session(session);
    if (!nhaKhoa) throw new LoiPhuKienImplant("Không tìm thấy nha khoa của đơn hàng.");
    const ghiChu = `Phụ kiện implant của đơn hàng ${donHang.maDonHang}`;
    const soPhieuDaLap = await PhieuMuonVatLieu.countDocuments({ ghiChu, donHang: { $exists: true } }).session(session);
    await new PhieuMuonVatLieu({
        soPhieu: `IMPLANT-${donHang.maDonHang}${soPhieuDaLap ? `-${soPhieuDaLap + 1}` : ""}`,
        donHang: donHang._id,
        loai: "Cho mượn",
        trangThaiNhan: "Đã nhận",
        nhanVien,
        doiTac: {
            ten: nhaKhoa.tenGiaoDich || nhaKhoa.hoVaTen,
            diaChi: nhaKhoa.diaChiCuThe,
            soDienThoai: nhaKhoa.soDienThoai,
        },
        ghiChu,
        danhSachVatLieu,
    }).save({ session });
    return changes;
}

async function chanXoaVatLieuDangMuon(ids, session) {
    const dangling = await PhieuMuonVatLieu.exists({
        donHang: { $exists: true },
        trangThaiTra: "Chưa trả",
        "danhSachVatLieu.vatLieu": { $in: ids },
    }).session(session);
    if (dangling) throw new LoiPhuKienImplant("Hãy trả phụ kiện implant đang cho mượn trước khi xóa vật liệu.", 409);
}

module.exports = {
    LoiPhuKienImplant, timPhieuImplant, docPhieuImplant,
    dongBoPhieuImplant, traPhieuImplant, chanXoaVatLieuDangMuon,
};
