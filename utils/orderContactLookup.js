const mongoose = require("mongoose");

const PAGE_SIZE = 40;

async function orderContactLookup(req, res, { model, fields, searchFields, byClinic = false }) {
    const { nhaKhoa, q, offset } = req.query;
    if (byClinic && (typeof nhaKhoa !== "string" || !mongoose.isObjectIdOrHexString(nhaKhoa))) {
        return res.status(400).json({ message: "Nha khoa không hợp lệ" });
    }

    const filter = byClinic ? { nhaKhoa } : {};
    if (typeof q === "string" && q.trim()) {
        const escaped = q.trim().slice(0, 120).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        filter.$or = searchFields.map((field) => ({ [field]: { $regex: escaped, $options: "i" } }));
    }

    const start = typeof offset === "string" && /^\d+$/.test(offset) && Number.isSafeInteger(Number(offset))
        ? Number(offset)
        : 0;
    const rows = await model.find(filter).select(fields).sort({ _id: -1 }).skip(start).limit(PAGE_SIZE + 1).lean();
    return res.json({ data: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE });
}

module.exports = { orderContactLookup };
