const DanhMucPhanLoai = require("../models/DanhMucPhanLoai");

const chuanHoa = (ten) => ten.trim().normalize("NFC");
const khoaTen = (ten) => chuanHoa(ten).toLocaleLowerCase("vi");

async function layDanhMuc(Model, truong, macDinh) {
    const id = `${Model.modelName}:${truong}`;
    const hienTai = await DanhMucPhanLoai.findById(id);
    if (hienTai) return hienTai;

    const daDung = await Model.distinct(truong);
    const items = [...new Set([...macDinh, ...daDung].filter((ten) => typeof ten === "string" && ten.trim()))];
    try {
        return await DanhMucPhanLoai.create({ _id: id, items });
    } catch (error) {
        if (error.code !== 11000) throw error;
        return DanhMucPhanLoai.findById(id).orFail();
    }
}

function taoQuanLyDanhMuc(Model, danhMucMacDinh) {
    return {
        get: async (req, res) => {
            const danhMuc = await Promise.all(Object.entries(danhMucMacDinh).map(async ([truong, macDinh]) => {
                const { items } = await layDanhMuc(Model, truong, macDinh);
                return [truong, items];
            }));
            res.json(Object.fromEntries(danhMuc));
        },
        mutate: async (req, res) => {
            const { truong } = req.params;
            if (!Object.hasOwn(danhMucMacDinh, truong)) {
                return res.status(404).json({ message: "Không tìm thấy danh mục." });
            }

            const { method } = req;
            const tenCu = req.body?.tenCu;
            const value = req.body?.ten;
            const ten = typeof value === "string" ? chuanHoa(value) : "";
            if (method !== "DELETE" && (!ten || ten.length > 120 || khoaTen(ten) === "tất cả")) {
                return res.status(400).json({ message: "Tên phải có từ 1 đến 120 ký tự và khác “Tất cả”." });
            }

            const danhMuc = await layDanhMuc(Model, truong, danhMucMacDinh[truong]);
            const items = [...danhMuc.items];
            const index = method === "POST" ? -1 : items.indexOf(tenCu);
            if (method !== "POST" && index === -1) {
                return res.status(404).json({ message: "Mục này không còn trong danh mục. Hãy tải lại danh sách." });
            }
            if (method !== "DELETE" && items.some((item, i) => i !== index && khoaTen(item) === khoaTen(ten))) {
                return res.status(409).json({ message: "Tên này đã có trong danh mục." });
            }

            if (method === "POST") items.push(ten);
            else if (method === "PUT") items[index] = ten;
            else items.splice(index, 1);

            danhMuc.items = items;
            try {
                await danhMuc.save();
            } catch (error) {
                if (error.name !== "VersionError") throw error;
                return res.status(409).json({ message: "Danh mục vừa thay đổi. Hãy tải lại danh sách rồi thử lại." });
            }
            res.status(method === "POST" ? 201 : 200).json({ items, ten });
        },
    };
}

module.exports = taoQuanLyDanhMuc;
