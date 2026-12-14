const mongoose = require("mongoose");
const DonHang = require("../models/DonHang");
const NhaKhoa = require("../models/NhaKhoa");
const SanPham = require("../models/SanPham");
const HoaDon = require("../models/HoaDon");
const PhieuThu = require("../models/PhieuThu");
const { code, revenuePeriod } = require("../utils/saleRevenue");

const CLOSED_INVOICE_STATUSES = ["Chưa thanh toán", "Thanh toán một phần", "Đã thanh toán"];
const CANCELLED = ["Hủy", "Huỷ", "Đã hủy", "Đã huỷ"];
const productName = (value) => typeof value === "string" ? value.normalize("NFC").trim().replace(/\s+/gu, " ") : "";
const idOf = (value) => value == null ? "" : String(value);

function clinicLinks(clinics) {
    const byId = new Map();
    const counts = { crmCustomerCode: new Map(), crmId: new Map() };
    for (const clinic of clinics) {
        const link = { crmCustomerCode: clinic.crmCustomerCode, crmId: clinic.maCrm };
        byId.set(idOf(clinic._id), link);
        for (const [field, value] of Object.entries(link)) {
            if (code(value)) counts[field].set(value, (counts[field].get(value) || 0) + 1);
        }
    }
    return (id) => {
        const link = byId.get(id);
        if (!link) return { issue: "clinic_not_found" };
        const fields = Object.entries(link).filter(([, value]) => value != null && value !== "");
        if (!fields.length) return { issue: "missing_crm_link" };
        if (fields.some(([, value]) => !code(value))) return { issue: "invalid_crm_link" };
        if (fields.some(([field, value]) => counts[field].get(value) !== 1)) return { issue: "duplicate_crm_link" };
        return { link: Object.fromEntries(fields) };
    };
}

function createDataset(period, reportName, clinics) {
    const resolveClinic = clinicLinks(clinics);
    const issues = new Map();
    const invalidClinics = new Set();
    const customers = new Map();

    const issue = (reason, clinicId, sourceId) => {
        invalidClinics.add(clinicId);
        const info = issues.get(reason) || { count: 0, sourceIds: [] };
        info.count++;
        if (sourceId && info.sourceIds.length < 5) info.sourceIds.push(idOf(sourceId));
        issues.set(reason, info);
    };

    return {
        issue,
        customer(clinicId, sourceId, create) {
            if (invalidClinics.has(clinicId)) return null;
            if (customers.has(clinicId)) return customers.get(clinicId);
            const result = resolveClinic(clinicId);
            if (result.issue) {
                issue(result.issue, clinicId, sourceId);
                return null;
            }
            const customer = { ...result.link, ...create() };
            customers.set(clinicId, customer);
            return customer;
        },
        response(serialize = (value) => value, isValid = () => true) {
            for (const [id, row] of customers) {
                if (!invalidClinics.has(id) && !isValid(row)) issue("invalid_vnd_total", id, id);
            }
            if (issues.size) {
                console.warn("[crm-customer-revenue]", {
                    report: reportName, from: period.from, through: period.through,
                    issues: Object.fromEntries(issues),
                });
            }
            return {
                from: period.from, through: period.through, currency: "VND", complete: issues.size === 0,
                customers: [...customers].filter(([id]) => !invalidClinics.has(id)).map(([, row]) => serialize(row)),
            };
        },
    };
}

const readClinics = () => NhaKhoa.find({}, "crmCustomerCode maCrm").lean();

function readOnlyReport(name, read) {
    return async (req, res) => {
        try {
            const period = revenuePeriod(req.query);
            const range = { $gte: period.start, $lte: period.end };
            const recorded = { $or: [{ createdAt: { $lte: period.now } }, { createdAt: null }] };
            res.set("Cache-Control", "no-store");
            return res.json(await read(period, range, recorded));
        } catch (error) {
            if (error.status === 400) return res.status(400).json({ message: error.message });
            console.error("[crm-customer-revenue]", { report: name, reason: "read_failed", code: error.code });
            return res.status(500).json({ message: "Không đọc được dữ liệu doanh thu." });
        }
    };
}

exports.orderProducts = readOnlyReport("san-pham-don-hang", async (period, range, recorded) => {
    const [orders, clinics] = await Promise.all([
        DonHang.find({
            ngayNhan: range,
            "danhSachSanPham.loaiDon": "Mới",
            trangThai: { $nin: [...CANCELLED, "Đã xóa", "Đã xoá"] },
            ...recorded,
        }, "nhaKhoa danhSachSanPham.loaiDon danhSachSanPham.sanPham danhSachSanPham.soLuong").lean(),
        readClinics(),
    ]);
    const data = createDataset(period, "san-pham-don-hang", clinics);
    const productIds = new Set();
    for (const order of orders) {
        if (!Array.isArray(order.danhSachSanPham)) {
            data.issue("invalid_order_items", idOf(order.nhaKhoa), order._id);
            continue;
        }
        for (const line of order.danhSachSanPham) {
            if (line?.loaiDon === "Mới" && mongoose.isObjectIdOrHexString(line.sanPham)) productIds.add(idOf(line.sanPham).toLowerCase());
        }
    }
    const products = productIds.size ? await SanPham.find({ _id: { $in: [...productIds] } }, "tenSanPham").lean() : [];
    const names = new Map(products.map((product) => [idOf(product._id), productName(product.tenSanPham)]));
    for (const order of orders) {
        if (!Array.isArray(order.danhSachSanPham)) continue;
        const clinicId = idOf(order.nhaKhoa);
        for (const line of order.danhSachSanPham) {
            if (line?.loaiDon !== "Mới") continue;
            const name = names.get(idOf(line.sanPham).toLowerCase());
            if (!name || !Number.isSafeInteger(line.soLuong) || line.soLuong <= 0) {
                data.issue(!name ? "missing_product_name" : "invalid_quantity", clinicId, order._id);
                continue;
            }
            const row = data.customer(clinicId, order._id, () => ({ items: new Map() }));
            if (!row) continue;
            const key = name.toLowerCase();
            const previous = row.items.get(key);
            const quantity = (previous?.quantity || 0) + line.soLuong;
            if (!Number.isSafeInteger(quantity)) {
                data.issue("quantity_overflow", clinicId, order._id);
                continue;
            }
            row.items.set(key, { productName: previous?.productName || name, quantity });
        }
    }
    return data.response(({ items, ...link }) => ({ ...link, items: [...items.values()] }));
});

exports.closedRevenue = readOnlyReport("doanh-thu-da-chot", async (period, range, recorded) => {
    const [invoices, receipts, clinics] = await Promise.all([
        HoaDon.find({
            ngayXuatHoaDon: range, trangThai: { $in: CLOSED_INVOICE_STATUSES }, ...recorded,
        }, "nhaKhoa giaTriThanhToan").lean(),
        PhieuThu.find({
            trangThai: { $nin: CANCELLED },
            $and: [recorded, { $or: [{ ngayGhiNhanDoanhThu: range }, { ngayGhiNhanDoanhThu: null, ngayThu: range }] }],
        }, "nhaKhoa soTienThu").lean(),
        readClinics(),
    ]);
    const data = createDataset(period, "doanh-thu-da-chot", clinics);
    for (const [entries, amountField, totalField] of [
        [invoices, "giaTriThanhToan", "incurredVnd"],
        [receipts, "soTienThu", "paidVnd"],
    ]) {
        for (const entry of entries) {
            const clinicId = idOf(entry.nhaKhoa);
            const amount = entry[amountField];
            if (!Number.isFinite(amount)) {
                data.issue("invalid_amount", clinicId, entry._id);
                continue;
            }
            const row = data.customer(clinicId, entry._id, () => ({ incurredVnd: 0, paidVnd: 0 }));
            if (row) row[totalField] += amount;
        }
    }
    return data.response((row) => ({
        ...row, incurredVnd: Math.round(row.incurredVnd), paidVnd: Math.round(row.paidVnd),
    }), (row) => [row.incurredVnd, row.paidVnd].every((value) => value >= 0 && Number.isSafeInteger(Math.round(value))));
});
