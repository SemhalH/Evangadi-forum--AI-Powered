import { body } from "express-validator";
import { validationErrorHandler } from "../../../middleware/validation-handler.js";

export const updateProfileValidation = [
  body().custom((value) => {
    const allowed = ["firstName", "lastName", "avatarUrl", "bio"];
    const present = allowed.some((field) =>
      Object.prototype.hasOwnProperty.call(value || {}, field),
    );
    if (!present)
      throw new Error("Provide at least one profile field to update");
    return true;
  }),
  body("firstName")
    .optional()
    .isString()
    .withMessage("First name must be a string")
    .bail()
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage("First name must be between 2 and 50 characters"),
  body("lastName")
    .optional()
    .isString()
    .withMessage("Last name must be a string")
    .bail()
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage("Last name must be between 2 and 50 characters"),
  body("avatarUrl")
    .optional({ values: "null" })
    .custom((value) => {
      if (value === null || value === "") return true;
      if (typeof value !== "string") return false;
      if (value.length > 2048) return false;
      try {
        const url = new URL(value);
        return url.protocol === "http:" || url.protocol === "https:";
      } catch {
        return false;
      }
    })
    .withMessage("Avatar must be a valid HTTP or HTTPS URL"),
  body("bio")
    .optional({ values: "null" })
    .isLength({ max: 500 })
    .withMessage("Bio must be 500 characters or fewer"),
  validationErrorHandler,
];
