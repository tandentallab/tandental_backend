const test = require("node:test");
const assert = require("node:assert/strict");
const { revenuePeriod, buildRevenueReport } = require("../utils/saleRevenue");
const { xacThucCrm } = require("../middleware/crmApiKey");
const controller = require("../controllers/saleRevenueController");
const NhaKhoa = require("../models/NhaKhoa");
const HoaDon = require("../models/HoaDon");
const PhieuThu = require("../models/PhieuThu");

const clinic = {
    _id: "clinic-a",
    crmCustomerCode: "CUSTOMER_A",
    saleAssignments: [
        { crmSaleId: "SALE_1", effectiveOn: "2026-12-01" },
        { crmSaleId: "SALE_2", effectiveOn: "2027-01-10" },
    ],
};
const entry = (number, date, amount, kind = "invoice", nhaKhoa = clinic._id) => ({
    number, date: new Date(date), amount, kind, nhaKhoa,
});

test("commission boundaries include both days across the year and cutoff is query time", () => {
    const dates = { from: "2026-12-25", through: "2027-01-24" };
    const afterClose = revenuePeriod(dates, new Date("2027-01-24T17:00:00Z"));
    assert.equal(afterClose.start.toISOString(), "2026-12-24T17:00:00.000Z");
    assert.equal(afterClose.end.toISOString(), "2027-01-24T16:59:59.999Z");
    const at1900 = revenuePeriod(dates, new Date("2027-01-24T12:00:00Z"));
    assert.equal(at1900.end.toISOString(), "2027-01-24T12:00:00.000Z");
    assert.equal(at1900.today, "2027-01-24");
    assert.throws(() => revenuePeriod({ from: "2027-02-29", through: "2027-03-25" }), { status: 400 });
});

test("historical assignment, partial receipts, old-period receipts and signed adjustments", () => {
    const records = [
        entry("HD1", "2026-12-24T17:00:00Z", 100),
        entry("HD2", "2027-01-09T17:00:00Z", 200),
        entry("HD3", "2027-01-10T12:00:00Z", -20),
        // Receipt revenue uses its own date, irrespective of the invoice date.
        entry("PT1", "2027-01-05T00:00:00Z", 40, "receipt"),
        entry("PT2", "2027-01-10T12:00:00Z", 30, "receipt"),
    ];
    const report = buildRevenueReport([clinic], records, { through: "2027-01-24", today: "2027-01-25" });
    assert.deepEqual(report.totals, { incurredVnd: 280, paidVnd: 70 });
    assert.deepEqual(report.sales, [
        { crmSaleId: "SALE_1", revenueVnd: 100, paidVnd: 40 },
        { crmSaleId: "SALE_2", revenueVnd: 180, paidVnd: 30 },
    ]);
    assert.equal(report.saleComplete, true);
    assert.equal(report.customerComplete, true);
});

test("missing and duplicate mappings, duplicate documents and unassigned revenue prevent closing", () => {
    const noCode = { _id: "clinic-b" };
    const duplicateCode = { ...clinic, _id: "clinic-c" };
    const rows = [
        entry("HD1", "2027-01-03T02:00:00Z", 200, "invoice", noCode._id),
        entry("HD1", "2027-01-03T02:00:00Z", 100),
    ];
    const report = buildRevenueReport([clinic, noCode, duplicateCode], rows, { through: "2027-01-24", today: "2027-01-25" });
    assert.equal(report.unassignedRevenueVnd, 200);
    assert.equal(report.saleComplete, false);
    assert.equal(report.customerComplete, false);
    assert.ok(report.issues.some(({ reason }) => reason === "Trùng mã khách CRM"));
    assert.ok(report.issues.some(({ reason }) => reason === "Trùng số chứng từ"));
});

function response() {
    return { statusCode: 200, body: null, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; } };
}

test("integration middleware rejects missing and invalid API keys", (t) => {
    const previous = process.env.CRM_API_KEY;
    t.after(() => {
        if (previous === undefined) delete process.env.CRM_API_KEY;
        else process.env.CRM_API_KEY = previous;
    });
    process.env.CRM_API_KEY = "synthetic-api-key";
    for (const headers of [{}, { "x-api-key": "wrong" }]) {
        const res = response();
        xacThucCrm({ headers }, res, () => assert.fail("unexpected access"));
        assert.equal(res.statusCode, 401);
    }
    let authenticated = false;
    xacThucCrm({ headers: { "x-api-key": "synthetic-api-key" } }, response(), () => { authenticated = true; });
    assert.equal(authenticated, true);
});

test("API wire shapes, receipt cancellation filter, missing CRM code and negative VND", async (t) => {
    const query = { from: "2026-12-01", through: "2026-12-12" };
    const req = { query };
    let clinics = [clinic];
    let invoices = [entry("HD1", "2026-12-02T00:00:00Z", 100)];
    t.mock.method(NhaKhoa, "find", () => ({ lean: async () => clinics }));
    t.mock.method(HoaDon, "aggregate", async (pipeline) => {
        assert.deepEqual(pipeline[0].$match.ngayXuatHoaDon.$gte, new Date("2026-11-30T17:00:00Z"));
        assert.equal(pipeline[1].$project.amount, "$giaTriThanhToan");
        return invoices;
    });
    t.mock.method(PhieuThu, "aggregate", async (pipeline) => {
        assert.deepEqual(pipeline[0].$match.trangThai, { $ne: "Đã hủy" });
        assert.deepEqual(pipeline[1].$project.date, { $ifNull: ["$ngayGhiNhanDoanhThu", "$ngayThu"] });
        return [entry("PT1", "2026-12-03T00:00:00Z", 40, "receipt")];
    });
    const sale = response();
    await controller.saleRevenue(req, sale);
    assert.deepEqual(sale.body, { ...query, currency: "VND", complete: true, unassignedRevenueVnd: 0, sales: [{ crmSaleId: "SALE_1", revenueVnd: 100 }] });
    const customer = response();
    await controller.customerRevenue(req, customer);
    assert.deepEqual(customer.body, { ...query, currency: "VND", complete: true, customers: [{ crmCustomerCode: "CUSTOMER_A", incurredVnd: 100, paidVnd: 40 }] });
    clinics = [{ ...clinic, crmCustomerCode: null }];
    await controller.customerRevenue(req, customer);
    assert.equal(customer.body.complete, false);
    assert.deepEqual(customer.body.customers, []);
    invoices = [entry("ADJ1", "2026-12-04T00:00:00Z", -100)];
    await controller.saleRevenue(req, sale);
    assert.equal(sale.statusCode, 422);
});

test("19:00 queries exclude later postings and keep the current-month customer data usable", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-24T12:00:00Z") });
    t.mock.method(NhaKhoa, "find", () => ({ lean: async () => [clinic] }));
    const postings = [
        { ...entry("EARLY", "2027-01-24T11:59:59Z", 100), createdAt: new Date("2027-01-24T11:59:59Z") },
        { ...entry("LATE", "2027-01-24T12:00:01Z", 900), createdAt: new Date("2027-01-24T12:00:01Z") },
        { ...entry("BACKDATED", "2027-01-23T00:00:00Z", 900), createdAt: new Date("2027-01-24T12:00:01Z") },
    ];
    t.mock.method(HoaDon, "aggregate", async ([{ $match }]) => postings.filter((row) =>
        row.date >= $match.ngayXuatHoaDon.$gte && row.date <= $match.ngayXuatHoaDon.$lte &&
        row.createdAt <= $match.$or[0].createdAt.$lte,
    ));
    t.mock.method(PhieuThu, "aggregate", async ([{ $match }]) => {
        assert.deepEqual($match.$and[0].$or[0].createdAt.$lte, new Date("2027-01-24T12:00:00Z"));
        return [];
    });
    const res = response();
    await controller.customerRevenue({ query: { from: "2027-01-01", through: "2027-01-24" } }, res);
    assert.equal(res.body.complete, true);
    assert.equal(res.body.customers[0].incurredVnd, 100);
    await controller.saleRevenue({ query: { from: "2026-12-25", through: "2027-01-24" } }, res);
    assert.equal(res.body.complete, false);
    assert.deepEqual(res.body.sales, [
        { crmSaleId: "SALE_1", revenueVnd: 0 },
        { crmSaleId: "SALE_2", revenueVnd: 100 },
    ]);
});

test("bulk transfers append history for each clinic and reject another transfer on the same date", async (t) => {
    const ids = ["507f191e810c19729de860ea", "507f191e810c19729de860eb"];
    const actor = "507f191e810c19729de860ec";
    let saves = 0;
    const docs = ids.map((_id) => ({
        _id,
        saleAssignments: [{ crmSaleId: "SALE_1", effectiveOn: "2026-12-25" }],
        isModified: () => true,
        save: async ({ session }) => { assert.equal(session, "session"); saves++; },
    }));
    t.mock.method(NhaKhoa.db, "transaction", async (callback) => callback("session"));
    t.mock.method(NhaKhoa, "find", (filter) => ({
        session(value) {
            assert.equal(value, "session");
            return filter._id ? docs : { lean: async () => [] };
        },
    }));
    const req = { user: { id: actor }, body: { rows: ids.map((clinicId) => ({ clinicId, crmSaleId: "SALE_2", effectiveOn: "2027-01-10" })) } };
    const res = response();
    await controller.assign(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(saves, 2);
    for (const doc of docs) {
        assert.equal(doc.saleAssignments[0].crmSaleId, "SALE_1");
        assert.equal(doc.saleAssignments[1].crmSaleId, "SALE_2");
        assert.equal(doc.saleAssignments[1].assignedBy, actor);
    }
    req.body.rows[0].crmSaleId = "SALE_3";
    await controller.assign(req, res);
    assert.equal(res.statusCode, 409);
    assert.equal(saves, 2);
});
