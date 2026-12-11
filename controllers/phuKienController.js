const { layDanhMuc } = require("../models/DanhMucPhuKien");

const guiDanhMuc = (res, danhMuc, status = 200) =>
    res.status(status).json({ success: true, data: danhMuc.items });

const guiLoi = (res, status, message) => res.status(status).json({ success: false, message });

exports.getDanhMuc = async (req, res) => guiDanhMuc(res, await layDanhMuc());

exports.luuPhuKien = async (req, res) => {
    const { id } = req.params;
    const value = req.body?.tenPhuKien;
    const ten = typeof value === "string" ? value.trim().normalize("NFC") : "";
    if (!ten || ten.length > 120) {
        return guiLoi(res, 400, "Nhập tên phụ kiện từ 1 đến 120 ký tự.");
    }

    const danhMuc = await layDanhMuc();
    const item = id ? danhMuc.items.id(id) : null;
    if (id && !item) return guiLoi(res, 404, "Không tìm thấy phụ kiện.");

    const trungTen = danhMuc.items.some((other) =>
        !other._id.equals(item?._id) && other.tenPhuKien.toLocaleLowerCase("vi") === ten.toLocaleLowerCase("vi")
    );
    if (trungTen) return guiLoi(res, 409, "Tên phụ kiện đã tồn tại.");

    if (item) item.tenPhuKien = ten;
    else danhMuc.items.push({ tenPhuKien: ten });
    return luuDanhMuc(res, danhMuc, item ? 200 : 201);
};

exports.sapXepDanhMuc = async (req, res) => {
    const { ids, previousIds } = req.body || {};
    if (!Array.isArray(ids) || !Array.isArray(previousIds) ||
        ids.some((id) => typeof id !== "string") || previousIds.some((id) => typeof id !== "string")) {
        return guiLoi(res, 400, "Thứ tự phụ kiện không hợp lệ.");
    }

    const danhMuc = await layDanhMuc();
    const itemsById = new Map(danhMuc.items.map((item) => [String(item._id), item]));
    if (previousIds.length !== danhMuc.items.length ||
        danhMuc.items.some((item, index) => String(item._id) !== previousIds[index])) {
        return guiLoi(res, 409, "Danh mục vừa thay đổi. Hãy tải lại danh mục rồi thử lại.");
    }
    if (ids.length !== itemsById.size || new Set(ids).size !== ids.length ||
        ids.some((id) => !itemsById.has(id))) {
        return guiLoi(res, 400, "Thứ tự phụ kiện không hợp lệ.");
    }

    danhMuc.items = ids.map((id) => itemsById.get(id).toObject());
    return luuDanhMuc(res, danhMuc);
};

exports.xoaPhuKien = async (req, res) => {
    const danhMuc = await layDanhMuc();
    const item = danhMuc.items.id(req.params.id);
    if (!item) return guiLoi(res, 404, "Không tìm thấy phụ kiện.");
    item.deleteOne();
    return luuDanhMuc(res, danhMuc);
};

async function luuDanhMuc(res, danhMuc, status) {
    try {
        await danhMuc.save();
        return guiDanhMuc(res, danhMuc, status);
    } catch (error) {
        if (error.name === "VersionError") {
            return guiLoi(res, 409, "Danh mục vừa thay đổi. Hãy tải lại danh mục rồi thử lại.");
        }
        throw error;
    }
}
