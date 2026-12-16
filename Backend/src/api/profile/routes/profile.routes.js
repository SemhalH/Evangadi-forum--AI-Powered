import express from "express";
import { authenticateUser } from "../../../middleware/authentication.js";
import {
  getProfileController,
  updateProfileController,
  uploadAvatarController,
  removeAvatarController,
} from "../controller/profile.controller.js";
import { updateProfileValidation } from "../validations/profile.validation.js";
import { avatarUpload, ONLY_IMAGE_MESSAGE } from "../avatar.upload.config.js";
import { BadRequestError } from "../../../utils/errors/index.js";

const router = express.Router();

const uploadAvatar = (req, res, next) => {
  avatarUpload.single("avatar")(req, res, (error) => {
    if (!error) return next();
    if (error?.code === "LIMIT_FILE_SIZE") {
      return next(
        new BadRequestError("Profile picture must be 5 MB or smaller"),
      );
    }
    if (error?.message === ONLY_IMAGE_MESSAGE) {
      return next(new BadRequestError(ONLY_IMAGE_MESSAGE));
    }
    return next(new BadRequestError("Unable to process the profile picture"));
  });
};

router.get("/", authenticateUser, getProfileController);
router.patch(
  "/",
  authenticateUser,
  updateProfileValidation,
  updateProfileController,
);
router.post("/avatar", authenticateUser, uploadAvatar, uploadAvatarController);
router.delete("/avatar", authenticateUser, removeAvatarController);

export default router;
