import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/strict-catalogs.json", import.meta.url), "utf8"));
const source = Buffer.from(fixtures.cases.size.pdf, "base64").toString();

// Native QPDF warns on either mismatch, even when --no-warn hides stderr.
for (const size of [3, 4, 12]) {
  test(`qpdf validates trailer Size ${size} through native WASM`, async () => {
    const input = new TextEncoder().encode(source.replace("/Size 12", `/Size ${size}`));
    const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input, "/out.pdf": "KEEP" } });
    try {
      for (const operation of ["--show-object=trailer", "--show-npages", "out.pdf"]) {
        for (const flags of ["", "--warning-exit-0", "--no-warn", "--no-warn --warning-exit-0"]) {
          const result = await shell.exec(`qpdf in.pdf ${operation} ${flags}`);
          const status = size !== 4 && !flags.includes("--warning-exit-0") ? 3 : 0;
          const stdout = operation === "--show-npages" ? "0\n" : operation === "out.pdf" ? "" : `<< /Root 1 0 R /Size ${size} >>\n`;
          const warning = `WARNING: in.pdf: reported number of objects (${size}) is not one plus the highest object number (3)\nqpdf: operation succeeded with warnings${operation === "out.pdf" ? "; resulting file may have some problems" : ""}\n`;
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [status, stdout, size !== 4 && !flags.includes("--no-warn") ? warning : ""]);
          if (flags.includes("--no-warn") && operation !== "out.pdf") {
            const bounded = await shell.exec(`qpdf in.pdf ${operation} ${flags}`, { limits: { maxOutputBytes: Buffer.byteLength(stdout) } });
            assert.deepEqual([bounded.exitCode, bounded.stdout, bounded.stderr], [status, stdout, ""]);
          }
          assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), input);
          if (operation === "out.pdf") {
            const reopened = await shell.exec("qpdf out.pdf --show-npages");
            assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "0\n", ""]);
          } else assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), new TextEncoder().encode("KEEP"));
        }
      }
      const checked = await shell.exec("qpdf in.pdf --check --no-warn --warning-exit-0");
      assert.equal(checked.exitCode, 2);
      assert.equal(checked.stderr, "ERROR: file does not contain any pages\nqpdf: errors detected\n");
    } finally { await shell.dispose(); }
  });
}
