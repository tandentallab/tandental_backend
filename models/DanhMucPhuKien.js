const mongoose = require("mongoose");

const tenMacDinh = [
    "Analog", "Cây so màu", "Dấu sơ khởi", "Giá khớp", "Gối sáp",
    "Hàm khung", "Hàm tháo lắp", "Hàm đối diện", "Khay lấy dấu",
    "Răng cũ", "Sáp cắn", "Trụ abutment",
];

const schema = new mongoose.Schema({
    _id: String,
    items: [{
        tenPhuKien: { type: String, required: true, trim: true, maxlength: 120 },
    }],
}, { optimisticConcurrency: true });

const DanhMucPhuKien = mongoose.model("DanhMucPhuKien", schema);

async function layDanhMuc() {
    const id = "don-hang";
    const danhMuc = await DanhMucPhuKien.findById(id);
    if (danhMuc) return danhMuc;

    try {
        return await DanhMucPhuKien.create({
            _id: id,
            items: tenMacDinh.map((tenPhuKien) => ({ tenPhuKien })),
        });
    } catch (error) {
        if (error.code !== 11000) throw error;
        return DanhMucPhuKien.findById(id).orFail();
    }
}

module.exports = { layDanhMuc };
