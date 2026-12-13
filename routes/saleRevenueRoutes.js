const router = require("express").Router();
const { verifyToken, authorizeRoles } = require("../middleware/authMiddleware");
const controller = require("../controllers/saleRevenueController");

router.use(verifyToken, authorizeRoles());
router.get("/nha-khoa", controller.listClinics);
router.get("/doi-soat", controller.report);
router.patch("/phan-cong", controller.assign);

module.exports = router;
