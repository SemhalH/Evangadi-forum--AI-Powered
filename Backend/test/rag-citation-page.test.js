// Citation page navigation: a chunk can span pages, so each citation must
// report the page that actually holds the quoted text.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { withActiveAccount } from "../test-support/active-account.js";

process.env.JWT_SECRET ||= "rag-citation-test-secret";
process.env.RAG_SEARCH_THRESHOLD = "0.45";
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-citation-"));
process.env.RAG_UPLOAD_DIR = uploadDir;

const { db } = await import("../db/config.js");
const { default: ragRoutes } = await import("../src/api/rag/routes/rag.routes.js");
const { errorHandler } = await import("../src/middleware/error-handler.js");
const { geminiEmbeddingTransport, geminiTextTransport } = await import(
  "../src/api/rag/service/ragGemini.service.js"
);
const { chunkPages, extractPdfPages, findCitedPage } = await import(
  "../src/api/rag/service/rag.service.js"
);
const jwt = (await import("jsonwebtoken")).default;

const app = express();
app.use(express.json());
app.use("/api/rag", ragRoutes);
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

const originals = {
  execute: db.execute,
  embed: geminiEmbeddingTransport.requestEmbeddings,
  generate: geminiTextTransport.generateJson,
  warn: console.warn,
};
afterEach(() => {
  db.execute = originals.execute;
  geminiEmbeddingTransport.requestEmbeddings = originals.embed;
  geminiTextTransport.generateJson = originals.generate;
  console.warn = originals.warn;
});
after(async () => {
  fs.rmSync(uploadDir, { recursive: true, force: true });
  await new Promise((resolve) => server.close(resolve));
  await db.end();
});

/** The stored chunk covering `pages[from..to]`, shaped like a search result. */
const spanning = (pages) => ({
  excerpt: pages.map((p) => p.text).join(" "),
  page_start: pages[0].num,
  page_end: pages.at(-1).num,
});

const PAGES = [
  { num: 1, text: "Overview. The system was started in Bishoftu by four volunteers." },
  { num: 2, text: "Backup policy. Encryption keys rotate every 17 days." },
  { num: 3, text: "Lending rules. A reader may borrow at most 9 books at one time." },
];

/** Minimal valid PDF with one line of Helvetica text per page. */
const makePdf = (lines) => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${lines.length} /Kids [${lines.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  lines.forEach((line, i) => {
    const stream = `BT /F1 10 Tf 20 700 Td (${line}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  });
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
};

fs.mkdirSync(path.join(uploadDir, "7"), { recursive: true });
const pdfPath = path.join(uploadDir, "7", "three.pdf");
fs.writeFileSync(pdfPath, makePdf(PAGES.map((p) => p.text)));

// Both facts sit after the first page of their chunk (pages 1-3 and 2-3).
const { chunks } = chunkPages(await extractPdfPages(pdfPath), {
  chunkSize: 130,
  overlap: 10,
});
const vector = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));

test("finds the page holding the quote, wherever it is in the chunk", () => {
  const chunk = spanning(PAGES);
  const page = (quote) => findCitedPage(PAGES, chunk, [quote]);
  assert.equal(page("started in Bishoftu by four volunteers"), 1);
  assert.equal(page("Encryption keys rotate every 17 days."), 2);
  assert.equal(page("borrow at most 9 books"), 3);
});

test("ignores case, spacing, punctuation, ellipses and prompt escaping", () => {
  const pages = [
    { num: 4, text: "Intro text only." },
    { num: 5, text: "Limits:  size  <  10 MB,\nalways." },
  ];
  const chunk = {
    excerpt: "Intro text only. Limits: size < 10 MB, always.",
    page_start: 4,
    page_end: 5,
  };
  assert.equal(findCitedPage(pages, chunk, ["SIZE &lt; 10 mb always"]), 5);
  assert.equal(findCitedPage(pages, chunk, ["… size < 10 MB ..."]), 5);
});

test("matches non-Latin text", () => {
  const pages = [
    { num: 1, text: "መግቢያ ጽሑፍ።" },
    { num: 2, text: "አንድ አንባቢ ዘጠኝ መጻሕፍት መዋስ ይችላል።" },
  ];
  assert.equal(findCitedPage(pages, spanning(pages), ["ዘጠኝ መጻሕፍት"]), 2);
});

test("a quote crossing a page break opens the page where it starts", () => {
  assert.equal(
    findCitedPage(PAGES, spanning(PAGES), ["every 17 days. Lending rules."]),
    2,
  );
});

test("returns null when the page cannot be determined", () => {
  const chunk = spanning(PAGES);
  assert.equal(findCitedPage(PAGES, chunk, []), null);
  assert.equal(findCitedPage(PAGES, chunk, ["not in this document"]), null);
  assert.equal(findCitedPage(PAGES, chunk, ["... !"]), null);
  assert.equal(findCitedPage(PAGES, chunk, ["the"]), 1); // only on page 1
  assert.equal(findCitedPage(PAGES, chunk, ["a"]), null); // on several pages
  assert.equal(findCitedPage(PAGES, { ...chunk, excerpt: "other file" }, ["file"]), null);
});

test("a later quote is used when the first one cannot be located", () => {
  assert.equal(
    findCitedPage(PAGES, spanning(PAGES), ["invented words", "9 books"]),
    3,
  );
});

test("repeated text is resolved inside the cited chunk's own pages", () => {
  const same = "Repeated heading and body.";
  const pages = [
    { num: 1, text: same },
    { num: 2, text: "Unique second page." },
    { num: 3, text: same },
    { num: 4, text: "Final fact: 42." },
  ];
  const chunk = { excerpt: `${same} Final fact: 42.`, page_start: 3, page_end: 4 };
  assert.equal(findCitedPage(pages, chunk, ["Repeated heading"]), 3);
  assert.equal(findCitedPage(pages, chunk, ["fact: 42"]), 4);
});

// ---------------------------------------------------------------------------
// HTTP: a real three-page PDF, real extraction and chunking, fake DB + Gemini
// ---------------------------------------------------------------------------

const ask = async ({ reply, storagePath = "7/three.pdf" }) => {
  db.execute = withActiveAccount(async (sql) => {
    if (sql.includes("FROM documents WHERE")) {
      return [[{ document_id: 5, user_id: 7, title: "three.pdf", mime_type: "application/pdf", storage_path: storagePath, byte_size: 1, status: "ready" }]];
    }
    return [
      chunks.map((c) => ({ ...c, chunk_id: 100 + c.chunk_index, embedding: JSON.stringify(vector) })),
    ];
  });
  geminiEmbeddingTransport.requestEmbeddings = async (texts) => texts.map(() => vector);
  geminiTextTransport.generateJson = async () => JSON.stringify(reply);
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/rag/documents/5/query`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${jwt.sign({ id: 7 }, process.env.JWT_SECRET)}`,
      },
      body: JSON.stringify({ query: "question" }),
    },
  );
  return { status: response.status, body: await response.json() };
};

const refOf = (fact) => chunks.findIndex((c) => c.content.includes(fact)) + 1;
const reply = () => ({
  answer: "Keys rotate every 17 days [a]. Nine books [b].",
  found: true,
  citations: [refOf("17 days"), refOf("9 books")],
  quotes: [
    { ref: refOf("17 days"), quote: "rotate every 17 days" },
    { ref: refOf("9 books"), quote: "at most 9 books" },
  ],
});

test("the fixture really has chunks whose facts are past their first page", () => {
  for (const [fact, factPage] of [["17 days", 2], ["9 books", 3]]) {
    const chunk = chunks[refOf(fact) - 1];
    assert.ok(chunk.page_start < factPage);
    assert.equal(chunk.page_end, 3);
  }
});

test("query returns the exact page for each citation of a spanning chunk", async () => {
  const res = await ask({ reply: reply() });
  assert.equal(res.status, 200);
  const pages = Object.fromEntries(res.body.data.citations.map((c) => [c.ref, c.page]));
  assert.deepEqual(pages, { [refOf("17 days")]: 2, [refOf("9 books")]: 3 });
  assert.equal(JSON.stringify(res.body).includes("three.pdf"), false);
});

test("without quotes the citation keeps its range and has no page", async () => {
  const res = await ask({ reply: { ...reply(), quotes: undefined } });
  assert.equal(res.status, 200);
  assert.ok(res.body.data.citations.every((c) => !("page" in c) && c.page_start));
});

test("an unreadable PDF never fails the question", async () => {
  console.warn = () => {};
  const res = await ask({ reply: reply(), storagePath: "7/missing.pdf" });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.citations.length, 2);
  assert.ok(res.body.data.citations.every((c) => !("page" in c)));
});
