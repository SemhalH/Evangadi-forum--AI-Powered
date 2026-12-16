/**
 * Runs work after the HTTP response has gone out, so how long it takes (a
 * database lookup, a call to the email provider) cannot be timed by a client.
 * "Forgot password" and "resend verification" depend on this: the answer must
 * look the same, and arrive as fast, whether or not the account exists.
 *
 * A failure is logged with a short code only (never the error text, which
 * could carry an address or a token) and never reaches the client.
 */
const pending = new Set();

export const runInBackground = (task, work) => {
  const promise = Promise.resolve()
    .then(work)
    .catch((error) => {
      console.error("[auth] background task failed", {
        task,
        code: error?.code ?? error?.name ?? "unknown",
      });
    })
    .finally(() => pending.delete(promise));
  pending.add(promise);
  return promise;
};

/** Resolves when everything started so far has finished (used by tests). */
export const waitForBackgroundWork = async () => {
  while (pending.size > 0) await Promise.allSettled([...pending]);
};
