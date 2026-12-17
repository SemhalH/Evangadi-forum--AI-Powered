/**
 * Combines the user saved with the session and the live copy from
 * GET /api/auth/me when a session is restored.
 *
 * The live copy wins for every field it carries (role, status, name and the
 * avatar, including a removed avatar sent as null). Fields it does not carry
 * are kept from the saved user, so an older server, or one that leaves a field
 * out, cannot wipe what the browser already knows. A different account's data
 * is never mixed in.
 */
export function mergeSessionUser(storedUser, liveUser) {
  if (!liveUser) return storedUser ?? null;
  if (!storedUser || Number(storedUser.id) !== Number(liveUser.id))
    return liveUser;
  return { ...storedUser, ...liveUser };
}
