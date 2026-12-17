// The app uses its own ActionDialog instead of the browser's pop-ups, which
// cannot be styled, block the page and give no room for validation messages.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

const sourceFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(jsx?|tsx?|mjs)$/.test(entry.name) ? [full] : [];
  });

// window.alert(…), alert(…), globalThis.confirm(…), self.prompt (…) and so on,
// but not methods of other objects (dialog.confirm, service.prompt).
const NATIVE_POPUP = /(?<![\w$.])(?:(?:window|globalThis|self)\s*\.\s*)?(alert|confirm|prompt)\s*\(/g;

test("no window.alert, window.confirm or window.prompt calls remain in frontend/src", () => {
  const files = sourceFiles(SRC);
  assert.ok(files.length > 20, "the scan found the source files");
  const found = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      const code = line.replace(/\/\/.*$/, "");
      for (const match of code.matchAll(NATIVE_POPUP)) {
        found.push(`${path.relative(SRC, file)}:${index + 1}: ${match[0]}`);
      }
    });
  }
  assert.deepEqual(found, []);
});

test("the scan itself recognises native pop-up calls", () => {
  const hits = (code) => [...code.matchAll(NATIVE_POPUP)].length;
  assert.equal(hits('window.confirm("Delete?")'), 1);
  assert.equal(hits('window.prompt("Reason:")'), 1);
  assert.equal(hits("alert('x')"), 1);
  assert.equal(hits("globalThis.confirm ( 'x' )"), 1);
  assert.equal(hits("askDialog.confirm(x); service.prompt(y); confirmOwnReport(r)"), 0);
});
