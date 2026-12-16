import express from "express";
import { authenticateUser } from "../../middleware/authentication.js";
import { createReportValidation } from "./report.validation.js";
import {
  createReportController,
  listMyReportsController,
} from "./report.controller.js";

const router = express.Router();
router.use(authenticateUser);
router.post("/", createReportValidation, createReportController);
router.get("/mine", listMyReportsController);

export default router;
