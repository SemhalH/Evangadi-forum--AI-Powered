import { StatusCodes } from "http-status-codes";
import {
  getProfileService,
  updateProfileService,
  uploadAvatarService,
  removeAvatarService,
} from "../service/profile.service.js";
import {
  hasSupportedImageSignature,
  INVALID_IMAGE_MESSAGE,
} from "../avatar.upload.config.js";
import { BadRequestError } from "../../../utils/errors/index.js";
import fs from "fs/promises";

export const getProfileController = async (req, res, next) => {
  try {
    const profile = await getProfileService(req.user.id);
    res.status(StatusCodes.OK).json({ success: true, ...profile });
  } catch (error) {
    next(error);
  }
};

export const updateProfileController = async (req, res, next) => {
  try {
    const result = await updateProfileService(req.user.id, req.body);
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Profile updated successfully.",
      ...result,
    });
  } catch (error) {
    next(error);
  }
};

export const uploadAvatarController = async (req, res, next) => {
  try {
    if (!req.file) throw new BadRequestError("An image file is required");

    const validSignature = await hasSupportedImageSignature(req.file.path);
    if (!validSignature) {
      await fs.unlink(req.file.path).catch(() => {});
      throw new BadRequestError(INVALID_IMAGE_MESSAGE);
    }

    const result = await uploadAvatarService(req.user.id, req.file);
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Profile picture uploaded successfully.",
      ...result,
    });
  } catch (error) {
    if (req.file?.path) await fs.unlink(req.file.path).catch(() => {});
    next(error);
  }
};

export const removeAvatarController = async (req, res, next) => {
  try {
    const result = await removeAvatarService(req.user.id);
    res.status(StatusCodes.OK).json({
      success: true,
      message: "Profile picture removed.",
      ...result,
    });
  } catch (error) {
    next(error);
  }
};
