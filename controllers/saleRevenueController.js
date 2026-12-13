const mongoose = require("mongoose");
const NhaKhoa = require("../models/NhaKhoa");
const HoaDon = require("../models/HoaDon");
const PhieuThu = require("../models/PhieuThu");
const { INVOICE_DATE, INVOICE_AMOUNT, RECEIPT_DATE, RECEIPT_AMOUNT, ACTIVE_RECEIPT } = require("../utils/accountingRevenue");
const { validDate, code, revenuePeriod, buildRevenueReport } = require("../utils/saleRevenue");

const clinicFields = "tenGiaoDich hoVaTen maCrm crmCustomerCode saleAssignments";
const error = (status, message) => Object.assign(new Error(message), { status });
const sendError = (res, err) => {
    if (err.code === 11000 || err.name === "VersionError") {
        return res.status(409).json({ message: "Mã khách CRM bị trùng hoặc dữ liệu vừa thay đổi. Hãy tải lại và kiểm tra." });
    }
    return res.status(err.status || 500).json({ message: err.status ? err.message : "Không xử lý được đối soát Sale." });
};

async function readReport(query) {
    const period = revenuePeriod(query);
    const range = { $gte: period.start, $lte: period.end };
    const recorded = { $or: [{ createdAt: { $lte: period.now } }, { createdAt: null }] };
    const [clinics, invoices, receipts] = await Promise.all([
        NhaKhoa.find({}, clinicFields).lean(),
        HoaDon.aggregate([
            { $match: { ngayXuatHoaDon: range, ...recorded } },
            { $project: { nhaKhoa: 1, number: "$soHoaDon", date: INVOICE_DATE, amount: INVOICE_AMOUNT, kind: { $literal: "invoice" } } },
        ]),
        PhieuThu.aggregate([
            { $match: { ...ACTIVE_RECEIPT, $and: [recorded, {
                $or: [{ ngayGhiNhanDoanhThu: range }, { ngayGhiNhanDoanhThu: null, ngayThu: range }],
            }] } },
            { $project: { nhaKhoa: 1, number: "$soPhieuThu", date: RECEIPT_DATE, amount: RECEIPT_AMOUNT, kind: { $literal: "receipt" } } },
        ]),
    ]);
    const { from, through } = period;
    return { from, through, currency: "VND", ...buildRevenueReport(clinics, [...invoices, ...receipts], period) };
}

function assertVnd(values) {
    if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) {
        throw error(422, "Có tổng tiền âm hoặc vượt giới hạn số nguyên VND. Kiểm tra báo cáo nội bộ trước khi đối soát CRM.");
    }
}

exports.saleRevenue = async (req, res) => {
    try {
        const { from, through, currency, saleComplete, unassignedRevenueVnd, sales } = await readReport(req.query);
        const result = sales.map(({ crmSaleId, revenueVnd }) => ({ crmSaleId, revenueVnd }));
        assertVnd([unassignedRevenueVnd, ...result.map((row) => row.revenueVnd)]);
        res.json({ from, through, currency, complete: saleComplete, unassignedRevenueVnd, sales: result });
    } catch (err) {
        sendError(res, err);
    }
};

exports.customerRevenue = async (req, res) => {
    try {
        const { from, through, currency, customerComplete, customers } = await readReport(req.query);
        assertVnd(customers.flatMap(({ incurredVnd, paidVnd }) => [incurredVnd, paidVnd]));
        const result = customers.filter((row) => row.crmCustomerCode)
            .map(({ crmCustomerCode, incurredVnd, paidVnd }) => ({ crmCustomerCode, incurredVnd, paidVnd }));
        res.json({ from, through, currency, complete: customerComplete, customers: result });
    } catch (err) {
        sendError(res, err);
    }
};

exports.report = async (req, res) => {
    try {
        res.json(await readReport(req.query));
    } catch (err) {
        sendError(res, err);
    }
};

exports.listClinics = async (_req, res) => {
    try {
        res.json(await NhaKhoa.find({}, clinicFields).sort({ tenGiaoDich: 1, hoVaTen: 1 }).lean());
    } catch (err) {
        sendError(res, err);
    }
};

exports.assign = async (req, res) => {
    try {
        const rows = req.body?.rows;
        if (!Array.isArray(rows) || !rows.length || rows.length > 200) throw error(400, "Chọn từ 1 đến 200 nha khoa.");
        const ids = new Set();
        const codes = new Set();
        for (const row of rows) {
            if (!row || typeof row.clinicId !== "string" || !mongoose.isObjectIdOrHexString(row.clinicId)) {
                throw error(400, "ID nha khoa không hợp lệ.");
            }
            const id = row.clinicId.toLowerCase();
            if (ids.has(id)) throw error(400, "Nha khoa xuất hiện nhiều lần.");
            ids.add(id);
            if (row.crmCustomerCode !== undefined) {
                if (!code(row.crmCustomerCode)) throw error(400, "Mã khách CRM không hợp lệ.");
                if (codes.has(row.crmCustomerCode)) throw error(409, "Mã khách CRM xuất hiện nhiều lần.");
                codes.add(row.crmCustomerCode);
            }
            if (row.crmSaleId !== undefined || row.effectiveOn !== undefined) {
                if (!code(row.crmSaleId) || !validDate(row.effectiveOn)) throw error(400, "Cần mã Sale CRM và ngày hiệu lực hợp lệ.");
            } else if (row.crmCustomerCode === undefined) {
                throw error(400, "Chưa nhập mã khách hoặc thông tin phân công.");
            }
        }

        await NhaKhoa.db.transaction(async (session) => {
            const docs = await NhaKhoa.find({ _id: { $in: [...ids] } }, clinicFields).session(session);
            if (docs.length !== rows.length) throw error(404, "Có nha khoa không còn tồn tại.");
            const byId = new Map(docs.map((doc) => [String(doc._id), doc]));
            const existingCodes = await NhaKhoa.find({ crmCustomerCode: { $in: [...codes] } }, "crmCustomerCode").session(session).lean();
            const ownerByCode = new Map(existingCodes.map((item) => [item.crmCustomerCode, String(item._id)]));
            const assignedAt = new Date();
            for (const row of rows) {
                const id = row.clinicId.toLowerCase();
                const doc = byId.get(id);
                if (row.crmCustomerCode !== undefined) {
                    const owner = ownerByCode.get(row.crmCustomerCode);
                    if (owner && owner !== id) throw error(409, "Mã khách CRM đã thuộc nha khoa khác.");
                    doc.crmCustomerCode = row.crmCustomerCode;
                }
                if (row.crmSaleId) {
                    const existing = doc.saleAssignments.find((item) => item.effectiveOn === row.effectiveOn);
                    if (existing && existing.crmSaleId !== row.crmSaleId) throw error(409, "Đã có phân công khác tại ngày hiệu lực này.");
                    if (!existing) doc.saleAssignments.push({
                        crmSaleId: row.crmSaleId, effectiveOn: row.effectiveOn, assignedBy: req.user.id, assignedAt,
                    });
                }
                if (doc.isModified()) await doc.save({ session });
            }
        });
        res.json({ updated: rows.length });
    } catch (err) {
        sendError(res, err);
    }
};
