const test = require("node:test");
const assert = require("node:assert/strict");
const router = require("../routes/tichHopRoutes");
const DonHang = require("../models/DonHang");
const NhaKhoa = require("../models/NhaKhoa");
const SanPham = require("../models/SanPham");
const HoaDon = require("../models/HoaDon");
const PhieuThu = require("../models/PhieuThu");

const PRODUCT_A = "507f191e810c19729de860ea";
const PRODUCT_B = "507f191e810c19729de860eb";
const range = { from: "2026-12-01", through: "2027-01-02" };
const clinics = [{ _id: "a", crmCustomerCode: "KH01", maCrm: "id-01" }, { _id: "b", maCrm: "id-02" }];
const product = (sanPham = PRODUCT_A, soLuong = 1, loaiDon = "Mới") => ({ sanPham, soLuong, loaiDon });
const order = (id, lines, extra = {}) => ({
    _id: id, nhaKhoa: "a", ngayNhan: new Date("2026-12-01T00:00:00Z"),
    createdAt: new Date("2026-12-01T00:00:00Z"), danhSachSanPham: lines, ...extra,
});

function modelRows(t, model, rows, read = (values) => values) {
    t.mock.method(model, "find", (filter, fields) => ({ lean: async () => read(rows, filter, fields) }));
}

const inRange = (value, filter) => value >= filter.$gte && value <= filter.$lte;
const createdInTime = (row, recorded) => row.createdAt == null || row.createdAt <= recorded.$or[0].createdAt.$lte;

async function request(path, query = range, sentKey = "mock-key") {
    const previous = process.env.CRM_API_KEY;
    process.env.CRM_API_KEY = "mock-key";
    try {
        const layer = router.stack.find(({ route }) => route?.path === path && route.methods.get);
        const [auth, handler] = layer.route.stack.map((item) => item.handle);
        const res = {
            statusCode: 200, body: null, set() {},
            status(value) { this.statusCode = value; return this; },
            json(value) { this.body = value; return this; },
        };
        const req = { query, headers: sentKey == null ? {} : { "x-api-key": sentKey } };
        let handled;
        auth(req, res, () => { handled = handler(req, res); });
        await handled;
        return res;
    } finally {
        if (previous === undefined) delete process.env.CRM_API_KEY;
        else process.env.CRM_API_KEY = previous;
    }
}

test("both new GET routes require an API key and validate calendar dates", async (t) => {
    for (const path of ["/san-pham-don-hang", "/doanh-thu-da-chot"]) {
        assert.equal((await request(path, range, null)).statusCode, 401);
        assert.equal((await request(path, range, "wrong")).statusCode, 401);
        assert.equal((await request(path, { from: "2026-02-30", through: "2026-03-01" })).statusCode, 400);
        assert.equal((await request(path, { from: "2026-12-02", through: "2026-12-01" })).statusCode, 400);
    }
});

test("order products honor both date boundaries, query time, cancellations and NFC grouping", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-02T12:00:00Z") });
    modelRows(t, NhaKhoa, clinics);
    modelRows(t, SanPham, [
        { _id: PRODUCT_A, tenSanPham: "Sứ Titan" },
        { _id: PRODUCT_B, tenSanPham: "  SỨ   TITAN ".normalize("NFD") },
    ]);
    modelRows(t, DonHang, [
        order("before", [product(PRODUCT_A, 40)], { ngayNhan: new Date("2026-11-30T16:59:59.999Z") }),
        order("first", [product(PRODUCT_A, 2), product(PRODUCT_B, 3), product(PRODUCT_A, 40, "Hàng sửa"), product(PRODUCT_A, 40, "Hàng làm lại"), product(PRODUCT_A, 40, "Hàng bảo hành")], {
            ngayNhan: new Date("2026-11-30T17:00:00Z"), daXuatHoaDon: true,
        }),
        order("second", [product()], { ngayNhan: new Date("2027-01-02T12:00:00Z") }),
        order("after-call", [product(PRODUCT_A, 40)], { ngayNhan: new Date("2027-01-02T12:00:00.001Z") }),
        order("backdated", [product(PRODUCT_A, 40)], { createdAt: new Date("2027-01-02T12:00:00.001Z") }),
        order("cancelled", [product(PRODUCT_A, 40)], { trangThai: "Đã hủy" }),
        order("deleted", [product(PRODUCT_A, 40)], { trangThai: "Đã xóa" }),
    ], (rows, filter, fields) => {
        assert.equal(fields.includes("benhNhan"), false);
        assert.equal(Object.hasOwn(filter, "daXuatHoaDon"), false);
        assert.equal(filter.ngayNhan.$gte.toISOString(), "2026-11-30T17:00:00.000Z");
        assert.equal(filter.ngayNhan.$lte.toISOString(), "2027-01-02T12:00:00.000Z");
        return rows.filter((row) => inRange(row.ngayNhan, filter.ngayNhan) && createdInTime(row, filter) &&
            !filter.trangThai.$nin.includes(row.trangThai) &&
            row.danhSachSanPham.some((line) => line.loaiDon === filter["danhSachSanPham.loaiDon"]));
    });
    const res = await request("/san-pham-don-hang");
    assert.deepEqual(res.body, {
        ...range, currency: "VND", complete: true,
        customers: [{ crmCustomerCode: "KH01", crmId: "id-01", items: [{ productName: "Sứ Titan", quantity: 6 }] }],
    });
});

test("closed invoices and receipts form a union; drafts and cancelled receipts stay out", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-03T12:00:00Z") });
    modelRows(t, NhaKhoa, [...clinics, { _id: "c", crmCustomerCode: "KH03" }]);
    modelRows(t, HoaDon, [
        { nhaKhoa: "a", giaTriThanhToan: 100.4, trangThai: "Chưa thanh toán" },
        { nhaKhoa: "a", giaTriThanhToan: 200.4, trangThai: "Thanh toán một phần" },
        { nhaKhoa: "a", giaTriThanhToan: 50, trangThai: "Đã thanh toán" },
        { nhaKhoa: "b", giaTriThanhToan: 900, trangThai: "Lưu tạm" },
    ], (rows, filter) => {
        assert.equal(filter.ngayXuatHoaDon.$lte.toISOString(), "2027-01-02T16:59:59.999Z");
        return rows.filter((row) => filter.trangThai.$in.includes(row.trangThai));
    });
    modelRows(t, PhieuThu, [
        { nhaKhoa: "b", soTienThu: 80, ngayThu: new Date("2026-12-10T00:00:00Z"), danhSachHoaDon: [{}, {}] },
        { nhaKhoa: "b", soTienThu: 20, ngayThu: new Date("2026-11-20T00:00:00Z"), ngayGhiNhanDoanhThu: new Date("2026-12-10T00:00:00Z") },
        { nhaKhoa: "b", soTienThu: 900, ngayThu: new Date("2026-12-10T00:00:00Z"), trangThai: "Đã hủy" },
        { nhaKhoa: "c", soTienThu: 0, ngayThu: new Date("2026-12-10T00:00:00Z") },
    ], (rows, filter, fields) => {
        assert.equal(fields.includes("danhSachHoaDon"), false);
        const [recorded, dates] = filter.$and;
        return rows.filter((row) => !filter.trangThai.$nin.includes(row.trangThai) && createdInTime(row, recorded) &&
            (row.ngayGhiNhanDoanhThu ? inRange(row.ngayGhiNhanDoanhThu, dates.$or[0].ngayGhiNhanDoanhThu) :
                inRange(row.ngayThu, dates.$or[1].ngayThu)));
    });
    const res = await request("/doanh-thu-da-chot");
    assert.deepEqual(res.body, {
        ...range, currency: "VND", complete: true, customers: [
            { crmCustomerCode: "KH01", crmId: "id-01", incurredVnd: 351, paidVnd: 0 },
            { crmId: "id-02", incurredVnd: 0, paidVnd: 100 },
            { crmCustomerCode: "KH03", incurredVnd: 0, paidVnd: 0 },
        ],
    });
});

test("bad mappings and product data mark the dataset incomplete with private diagnostics", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    modelRows(t, NhaKhoa, [...clinics, { _id: "duplicate", maCrm: "id-02" }, { _id: "missing" }, { _id: "invalid", crmCustomerCode: " bad " }]);
    modelRows(t, SanPham, [{ _id: PRODUCT_A, tenSanPham: "Sứ" }]);
    modelRows(t, DonHang, [
        order("valid", [product()]),
        order("duplicate-code", [product()], { nhaKhoa: "b" }),
        order("missing-code", [product()], { nhaKhoa: "missing" }),
        order("invalid-code", [product()], { nhaKhoa: "invalid" }),
        order("missing-name", [product(PRODUCT_B)], { nhaKhoa: "unknown" }),
        order("invalid-qty", [product(PRODUCT_A, 1.5)], { nhaKhoa: "unknown" }),
    ]);
    const res = await request("/san-pham-don-hang");
    assert.equal(res.body.complete, false);
    assert.deepEqual(res.body.customers, [{ crmCustomerCode: "KH01", crmId: "id-01", items: [{ productName: "Sứ", quantity: 1 }] }]);
    assert.deepEqual(Object.keys(warn.mock.calls[0].arguments[1].issues).sort(),
        ["duplicate_crm_link", "invalid_crm_link", "invalid_quantity", "missing_crm_link", "missing_product_name"]);
    assert.equal(Object.hasOwn(res.body, "issues"), false);
});

test("unsafe VND totals are flagged and empty sources return a complete empty dataset", async (t) => {
    t.mock.method(console, "warn", () => {});
    modelRows(t, NhaKhoa, clinics);
    modelRows(t, DonHang, []);
    modelRows(t, PhieuThu, []);
    const invoices = [{ nhaKhoa: "a", giaTriThanhToan: -10 }, { nhaKhoa: "b", giaTriThanhToan: Number.MAX_SAFE_INTEGER + 1 }];
    modelRows(t, HoaDon, invoices);
    assert.deepEqual((await request("/doanh-thu-da-chot")).body, { ...range, currency: "VND", complete: false, customers: [] });
    invoices.length = 0;
    for (const path of ["/san-pham-don-hang", "/doanh-thu-da-chot"]) {
        assert.deepEqual((await request(path)).body, { ...range, currency: "VND", complete: true, customers: [] });
    }
});
