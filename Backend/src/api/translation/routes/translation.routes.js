import { Router } from "express";
import { createTranslation } from "../controller/translation.controller.js";
import { authenticateUser } from "../../../middleware/authentication.js";
import { translationRateLimit } from "../translation.rateLimit.js";

const router = Router();

// Every translation is a paid Gemini call, so it needs a signed-in user and
// counts against that user's allowance.
router.post("/", authenticateUser, translationRateLimit, createTranslation);

export default router;
