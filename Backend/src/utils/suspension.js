import { BadRequestError } from "./errors/index.js";

export const MIN_SUSPENSION_DAYS = 1;
export const MAX_SUSPENSION_DAYS = 365;

export const validateSuspension = ({
  suspensionDays,
  reason,
  now = new Date(),
}) => {
  const days = Number(suspensionDays);
  if (
    !Number.isInteger(days) ||
    days < MIN_SUSPENSION_DAYS ||
    days > MAX_SUSPENSION_DAYS
  )
    throw new BadRequestError("Suspension days must be between 1 and 365");

  const cleanedReason = typeof reason === "string" ? reason.trim() : "";
  if (!cleanedReason)
    throw new BadRequestError("Suspension reason is required");
  if (cleanedReason.length > 255)
    throw new BadRequestError("Suspension reason is too long");

  const suspendedAt = new Date(now);
  return {
    suspendedAt,
    suspendedUntil: new Date(
      suspendedAt.getTime() + days * 24 * 60 * 60 * 1000,
    ),
    reason: cleanedReason,
  };
};
