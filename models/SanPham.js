const mongoose = require("mongoose");

const sanPhamSchema = new mongoose.Schema(
    {
        tenSanPham: {
            type: String,
            required: [true, "Vui lòng nhập tên sản phẩm"],
            trim: true,
        },
        donGiaChung: {
            type: Number,
            required: [true, "Vui lòng nhập đơn giá chung"],
            min: [0, "Đơn giá chung không được nhỏ hơn 0"],
        },
        donGiaRieng: {
            type: Number,
            default: null,
            min: [0, "Đơn giá riêng không được nhỏ hơn 0"],
        },
        loaiTinh: {
            type: String,
            required: [true, "Vui lòng chọn loại tính"],
        },
        loaiSanPham: {
            type: String,
            required: [true, "Vui lòng chọn loại sản phẩm"],
        },
        laSanPhamImplant: { type: Boolean, default: false },
        coMauRang: {
            type: Boolean,
            default: false,
        },
        // true = không gửi sản phẩm này sang CRM khi CRM bấm đồng bộ bảng giá
        khongDongBoCrm: {
            type: Boolean,
            default: false,
        },
        nhomSanPham: {
            type: String,
            required: [true, "Vui lòng chọn nhóm sản phẩm"],
        },
        // 👉 THÊM TRƯỜNG THỜI GIAN BẢO HÀNH MẶC ĐỊNH VÀO ĐÂY
        baoHanhMacDinh: {
            type: Number,
            min: 0,
            default: 0,
        },
        moTa: {
            type: String,
            trim: true,
            default: "",
        },
        loai: {
            type: String,
            enum: {
                values: ["Sản xuất", "Dịch vụ"],
                message: "{VALUE} không phải là loại hợp lệ",
            },
            required: [true, "Vui lòng chọn loại (Sản xuất hoặc Dịch vụ)"],
        },
        quyTrinh: [{
            tenCongDoan: String,
            thuTu: Number
        }],
    },
    {
        timestamps: true,
    }
);

module.exports = mongoose.model("SanPham", sanPhamSchema);
