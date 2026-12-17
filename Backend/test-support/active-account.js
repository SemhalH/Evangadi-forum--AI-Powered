// Lives outside test/ because `node --test` runs every file inside it.
const ACCOUNT_LOOKUP =
  "SELECT account_status, suspended_until, email_verified_at, token_version FROM users WHERE user_id = ? LIMIT 1";

/**
 * Wraps a fake `db.execute` so the account lookup made by `authenticateUser`
 * finds an active account. That lookup is not passed on, so a test's recorded
 * queries and "no database access" checks cover only the route's own work.
 */
export const withActiveAccount = (execute) => async (sql, params) => {
  if (String(sql).replace(/\s+/g, " ").trim() === ACCOUNT_LOOKUP) {
    // Active, verified, and on token version 0, like a token signed before
    // password resets existed.
    return [
      [
        {
          account_status: "active",
          suspended_until: null,
          email_verified_at: new Date(0),
          token_version: 0,
        },
      ],
      undefined,
    ];
  }
  return execute(sql, params);
};
