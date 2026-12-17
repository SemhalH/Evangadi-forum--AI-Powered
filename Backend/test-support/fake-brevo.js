// Lives outside test/ because `node --test` runs every file inside it.
//
// A local fake of Brevo's transactional email API (POST /v3/smtp/email). Point
// the mailer at it with BREVO_API_URL (or `config.apiUrl`). No network, no real
// key, no real email: only for tests.
import http from "node:http";

/**
 * modes: ok | 401 | 400 | 429 | 500 | hang | redirect | malformed | slow-body
 * `requests` keeps the path, headers and parsed JSON body of every call.
 * `redirectTargetHits` counts calls that reached the redirect's destination,
 * so a test can prove the API key was not forwarded.
 */
export const startFakeBrevo = async ({ apiKey = "test-brevo-key" } = {}) => {
  const requests = [];
  let mode = "ok";
  let nextMessageId = 1;
  let redirectTargetHits = 0;
  const sockets = new Set();

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      if (req.url === "/redirect-target") {
        redirectTargetHits += 1;
        res.writeHead(201, { "content-type": "application/json" });
        return res.end(JSON.stringify({ messageId: "<redirected@fake>" }));
      }

      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {
        // leave null
      }
      requests.push({ method: req.method, path: req.url, headers: req.headers, body });

      const json = (status, payload) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };

      if (mode === "hang") return; // never answers
      if (mode === "slow-body") {
        res.writeHead(201, { "content-type": "application/json" });
        res.write("{"); // headers arrive, the body never finishes
        return;
      }
      if (mode === "redirect") {
        res.writeHead(302, { location: "/redirect-target" });
        return res.end();
      }
      if (mode === "401" || req.headers["api-key"] !== apiKey) {
        return json(401, { code: "unauthorized", message: "Key not found" });
      }
      if (mode === "400") {
        return json(400, { code: "invalid_parameter", message: "bad sender" });
      }
      if (mode === "429") {
        return json(429, { code: "too_many_requests", message: "slow down" });
      }
      if (mode === "500") {
        return json(500, { code: "server_error", message: "boom" });
      }
      if (mode === "malformed") {
        res.writeHead(201, { "content-type": "text/plain" });
        return res.end("not json");
      }
      return json(201, { messageId: `<${nextMessageId++}@fake-brevo>` });
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    /** The value to use as BREVO_API_URL. */
    url: `${url}/v3/smtp/email`,
    apiKey,
    requests,
    get redirectTargetHits() {
      return redirectTargetHits;
    },
    setMode: (next) => {
      mode = next;
    },
    reset() {
      requests.length = 0;
      redirectTargetHits = 0;
      nextMessageId = 1;
      mode = "ok";
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
};
