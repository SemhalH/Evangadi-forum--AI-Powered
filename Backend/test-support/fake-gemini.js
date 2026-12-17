// Lives outside test/ because `node --test` runs every file inside it.
//
// A local fake of the Gemini REST API. Point the SDK at it with
// GOOGLE_GEMINI_BASE_URL. No network, no real key: only for tests.
import http from "node:http";

/**
 * modes: ok | 429 | 500 | hang | empty | blocked
 * `requests` keeps the path, headers and parsed JSON body of every call.
 */
export const startFakeGemini = async () => {
  const requests = [];
  let mode = "ok";
  let replyText = "Here is a helpful answer.";
  let delayMs = 0;
  // Answer this many upcoming calls with 503 UNAVAILABLE, then behave as `mode`.
  let unavailableCalls = 0;
  const sockets = new Set();

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {
        // leave null
      }
      requests.push({ path: req.url, headers: req.headers, body });

      const json = (status, payload) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };

      if (unavailableCalls > 0) {
        unavailableCalls -= 1;
        return json(503, {
          error: { code: 503, status: "UNAVAILABLE", message: "The model is overloaded." },
        });
      }
      if (mode === "hang") return; // never answers
      if (mode === "429") {
        return json(429, {
          error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "quota detail" },
        });
      }
      if (mode === "500") {
        return json(500, { error: { code: 500, status: "INTERNAL", message: "boom" } });
      }
      if (mode === "blocked") {
        return json(200, { promptFeedback: { blockReason: "SAFETY" } });
      }
      const text = mode === "empty" ? "   " : replyText;
      const answer = () =>
        json(200, {
          candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }],
        });
      return delayMs ? setTimeout(answer, delayMs) : answer();
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    setMode: (next) => {
      mode = next;
    },
    setReply: (text) => {
      replyText = text;
    },
    /** Answer the next `count` calls with 503 UNAVAILABLE (a temporary outage). */
    setUnavailableFor: (count) => {
      unavailableCalls = count;
    },
    /** Wait this long before a normal answer (a slow reply). */
    setDelay: (ms) => {
      delayMs = ms;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
};
