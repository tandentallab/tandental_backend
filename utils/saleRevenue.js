const dayjs = require("dayjs");
dayjs.extend(require("dayjs/plugin/utc"));
dayjs.extend(require("dayjs/plugin/timezone"));

const TZ = "Asia/Ho_Chi_Minh";
const validDate = (value) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
};
const code = (value) => typeof value === "string" && value.length > 0 && value.length <= 128 &&
    value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
const localDate = (date) => dayjs(date).tz(TZ).format("YYYY-MM-DD");

function revenuePeriod({ from, through }, now = new Date()) {
    if (!validDate(from) || !validDate(through) || from > through) {
        throw Object.assign(new Error("Khoảng ngày không hợp lệ. Dùng YYYY-MM-DD."), { status: 400 });
    }
    const start = dayjs.tz(from, TZ).toDate();
    const end = dayjs.tz(through, TZ).endOf("day").toDate();
    return { from, through, start, end: new Date(Math.min(+end, +now)), now, today: localDate(now) };
}

function buildRevenueReport(clinics, entries, { from, through, today }) {
    const byClinic = new Map(clinics.map((clinic) => [String(clinic._id), clinic]));
    const codeCounts = new Map();
    const assignments = new Map();
    const sales = new Map();
    for (const clinic of clinics) {
        const key = clinic.crmCustomerCode;
        if (code(key)) codeCounts.set(key, (codeCounts.get(key) || 0) + 1);
        const history = [...(clinic.saleAssignments || [])].sort((a, b) => b.effectiveOn.localeCompare(a.effectiveOn));
        assignments.set(String(clinic._id), history);
        if (from) {
            const firstSale = history.find((item) => item.effectiveOn <= from);
            const changes = history.filter((item) => item.effectiveOn > from && item.effectiveOn <= through);
            for (const assignment of [firstSale, ...changes]) {
                if (code(assignment?.crmSaleId)) {
                    sales.set(assignment.crmSaleId, { crmSaleId: assignment.crmSaleId, revenueVnd: 0, paidVnd: 0 });
                }
            }
        }
    }

    const buckets = new Map();
    const issues = [];
    const seen = new Set();
    let unmappedCustomer = false;
    let missingSale = false;
    let invalidLedger = false;

    const ordered = [...entries].sort((a, b) => +new Date(a.date) - +new Date(b.date));
    for (const entry of ordered) {
        const { kind, amount, number } = entry;
        const clinicId = entry.nhaKhoa == null ? null : String(entry.nhaKhoa);
        const clinic = byClinic.get(clinicId);
        const customerCode = clinic?.crmCustomerCode;
        const validCustomer = code(customerCode) && codeCounts.get(customerCode) === 1;
        const date = localDate(entry.date);
        const crmSaleId = assignments.get(clinicId)?.find((assignment) => assignment.effectiveOn <= date)?.crmSaleId;
        const issue = (reason) => issues.push({ clinicId, kind, number: number || String(entry._id || ""), date, amount, reason });
        const duplicateKey = number && `${kind}:${number}`;
        if (duplicateKey && seen.has(duplicateKey)) {
            invalidLedger = true;
            issue("Trùng số chứng từ");
        }
        if (duplicateKey) seen.add(duplicateKey);
        if (!Number.isFinite(amount)) {
            invalidLedger = true;
            issue("Số tiền không hợp lệ");
            continue;
        }
        if (!validCustomer) {
            unmappedCustomer = true;
            issue(codeCounts.get(customerCode) > 1 ? "Trùng mã khách CRM" : "Thiếu mã khách CRM");
        }
        if (!code(crmSaleId)) {
            issue("Chưa phân Sale tại ngày ghi nhận");
            if (kind === "invoice" && amount) missingSale = true;
        }

        if (!amount) continue;
        const bucket = buckets.get(clinicId) || {
            clinicId, name: clinic?.tenGiaoDich || clinic?.hoVaTen || "Không xác định nha khoa",
            crmCustomerCode: validCustomer ? customerCode : null, incurredVnd: 0, paidVnd: 0, bySale: new Map(),
        };
        const field = kind === "invoice" ? "incurredVnd" : "paidVnd";
        const roundedBefore = Math.round(bucket[field]);
        bucket[field] += amount;
        // Allocate rounding within each clinic so totals reconcile with accounting.
        const delta = Math.round(bucket[field]) - roundedBefore;
        const saleKey = code(crmSaleId) ? crmSaleId : null;
        const sale = sales.get(saleKey) || { crmSaleId: saleKey, revenueVnd: 0, paidVnd: 0 };
        const allocation = bucket.bySale.get(saleKey) || { crmSaleId: saleKey, incurredVnd: 0, paidVnd: 0 };
        sale[kind === "invoice" ? "revenueVnd" : "paidVnd"] += delta;
        allocation[field] += delta;
        sales.set(saleKey, sale);
        bucket.bySale.set(saleKey, allocation);
        buckets.set(clinicId, bucket);
    }

    const customers = [...buckets.values()].map((row) => ({
        ...row, incurredVnd: Math.round(row.incurredVnd), paidVnd: Math.round(row.paidVnd),
        bySale: [...row.bySale.values()],
    }));
    const unassignedRevenueVnd = sales.get(null)?.revenueVnd || 0;
    const unassignedPaidVnd = sales.get(null)?.paidVnd || 0;
    sales.delete(null);
    const saleRows = [...sales.values()].sort((a, b) => a.crmSaleId.localeCompare(b.crmSaleId));
    const totals = customers.reduce((sum, row) => ({
        incurredVnd: sum.incurredVnd + row.incurredVnd, paidVnd: sum.paidVnd + row.paidVnd,
    }), { incurredVnd: 0, paidVnd: 0 });
    return {
        customers, sales: saleRows, issues, totals, unassignedRevenueVnd, unassignedPaidVnd,
        saleComplete: through < today && !missingSale && !invalidLedger,
        customerComplete: through <= today && !unmappedCustomer && !invalidLedger,
    };
}

module.exports = { validDate, code, revenuePeriod, buildRevenueReport };
