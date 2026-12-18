const NhaKhoa = require('../models/NhaKhoa');
const BenhNhan = require('../models/BenhNhan');
const DonHang = require('../models/DonHang');
const { normalizeOrderCode, literalSearch, exactOrderConditions } = require('../utils/orderSearch');

const orderPreview = (query) => query
    .select('maDonHang nhaKhoa benhNhan trangThai')
    .populate('nhaKhoa', 'hoVaTen tenGiaoDich')
    .populate('benhNhan', 'hoVaTen soHoSo');

exports.globalSearch = async (req, res) => {
    try {
        const { q, types } = req.query;

        if (typeof q !== 'string' || q.trim() === '') {
            return res.status(200).json({
                success: true,
                data: { nhaKhoa: [], benhNhan: [], donHang: [] }
            });
        }

        const searchTypes = typeof types === 'string' ? types.split(',') : ['nhakhoa', 'benhnhan', 'donhang'];
        const keyword = q.trim();
        const regex = literalSearch(keyword);

        let results = { nhaKhoa: [], benhNhan: [], donHang: [] };
        const promises = [];

        // 1. Tìm Nha Khoa (Tìm theo hoVaTen hoặc tenGiaoDich)
        if (searchTypes.includes('nhakhoa')) {
            promises.push(
                NhaKhoa.find({
                    $or: [
                        { hoVaTen: regex },
                        { tenGiaoDich: regex }
                    ]
                })
                    .select('hoVaTen tenGiaoDich soDienThoai')
                    .limit(5).lean()
                    .then(data => results.nhaKhoa = data)
            );
        }

        // 2. Tìm Bệnh Nhân (Tìm theo hoVaTen hoặc soHoSo)
        if (searchTypes.includes('benhnhan')) {
            promises.push(
                BenhNhan.find({
                    $or: [
                        { hoVaTen: regex },
                        { soHoSo: regex }
                    ]
                })
                    .select('hoVaTen soHoSo namSinh gioiTinh')
                    .limit(5).lean()
                    .then(data => results.benhNhan = data)
            );
        }

        // 3. Tìm Đơn Hàng (Tìm theo Mã đơn, hoặc có chứa ID Nha Khoa/Bệnh nhân khớp tên)
        if (searchTypes.includes('donhang')) {
            promises.push(
                (async () => {
                    const orderCode = normalizeOrderCode(keyword);
                    if (orderCode) {
                        const exact = await orderPreview(DonHang.findOne({ maDonHang: orderCode })).lean();
                        results.donHang = exact ? [exact] : await orderPreview(
                            DonHang.find({ $or: exactOrderConditions(orderCode) })
                        ).limit(5).lean();
                        return;
                    }
                    const [matchedNhaKhoas, matchedBenhNhans] = await Promise.all([
                        NhaKhoa.find({
                            $or: [
                                { hoVaTen: regex },
                                { tenGiaoDich: regex }
                            ]
                        }).select('_id').lean(),
                        BenhNhan.find({
                            $or: [
                                { hoVaTen: regex },
                                { soHoSo: regex }
                            ]
                        }).select('_id').lean()
                    ]);

                    const nkIds = matchedNhaKhoas.map(nk => nk._id);
                    const bnIds = matchedBenhNhans.map(bn => bn._id);

                    // Truy vấn Đơn Hàng tổng hợp
                    const donHangData = await orderPreview(DonHang.find({
                        $or: [
                            { maDonHang: regex },
                            { nhaKhoa: { $in: nkIds } },
                            { benhNhan: { $in: bnIds } }
                        ]
                    }))
                        .limit(5).lean();

                    results.donHang = donHangData;
                })()
            );
        }

        await Promise.all(promises);

        res.status(200).json({ success: true, data: results });

    } catch (error) {
        console.error("Lỗi tìm kiếm toàn cục:", error);
        res.status(500).json({ success: false, message: "Lỗi server khi tìm kiếm" });
    }
};