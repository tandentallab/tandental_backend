const mongoose = require("mongoose");

const schema = new mongoose.Schema({
    _id: String,
    items: { type: [String], required: true },
}, { optimisticConcurrency: true });

module.exports = mongoose.model("DanhMucPhanLoai", schema);
