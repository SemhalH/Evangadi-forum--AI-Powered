/**
 * Turns the TRUST_PROXY environment variable into Express's "trust proxy"
 * setting, which decides whether `req.ip` may be read from X-Forwarded-For.
 *
 * Default is OFF: `req.ip` is the connecting socket, which a client cannot
 * fake. Turn it on only when the app really sits behind a reverse proxy you
 * control, because every request then lets that header decide who the client
 * is, and the per-address rate limits become only as trustworthy as the proxy.
 *
 *   (unset), "false", "0"     off
 *   "1", "2", ...             trust that many proxy hops in front of the app
 *   "loopback", "10.0.0.0/8"  trust those addresses (comma-separated list)
 *   "true"                    refused: trusts any client-supplied header
 */
export const parseTrustProxy = (value) => {
  const text = String(value ?? "").trim();
  if (!text || text.toLowerCase() === "false" || text === "0") return false;
  if (text.toLowerCase() === "true") {
    throw new Error(
      "TRUST_PROXY=true would let any client choose its own IP address. " +
        "Use the number of proxies in front of the app (e.g. 1) or a list of proxy addresses.",
    );
  }
  if (/^\d+$/.test(text)) return Number(text);
  return text;
};
