const normalizeOrderCode = (value) => {
    const compact = value.replace(/[\s\u200B-\u200D\uFEFF]/gu, "").toUpperCase();
    return /^TAN[0-9A-F]{8}$/.test(compact) ? compact : null;
};

const literalSearch = (value) => ({
    $regex: value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    $options: "i",
});

function exactOrderConditions(code) {
    return [
        { maDonHang: { $regex: `^${code}$`, $options: "i" } },
        {
            $and: [
                { $or: [{ maDonHang: null }, { maDonHang: "" }] },
                { $expr: { $eq: [{ $toUpper: { $substrBytes: [{ $toString: "$_id" }, 16, 8] } }, code.slice(3)] } },
            ],
        },
    ];
}

module.exports = { normalizeOrderCode, literalSearch, exactOrderConditions };
