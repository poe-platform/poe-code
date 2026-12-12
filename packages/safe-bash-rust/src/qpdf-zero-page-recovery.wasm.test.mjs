import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-selection-parity.json", import.meta.url), "utf8"));
const input = new Uint8Array(Buffer.from(fixtures.find(fixture => fixture.name === "zeroPages").pdf, "base64"));

test("qpdf rejects empty recovery before publication even with warning exit status disabled", async () => {
  const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input, "/out.pdf": "KEEP" } });
  try {
    for (const mode of ["--show-npages", "out.pdf"]) {
      const result = await shell.exec(`qpdf in.pdf ${mode} --warning-exit-0`);
      assert.deepEqual([result.exitCode, result.stdout], [2, ""]);
      assert.ok(result.stderr.endsWith("qpdf: in.pdf: unable to find any pages while recovering damaged file\n"));
      assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), new TextEncoder().encode("KEEP"));
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), input);
    }
  } finally { await shell.dispose(); }
});

test("qpdf creates, inspects and copies valid empty documents without recovery", async () => {
  const shell = await createRustWasmBash({ forceNative: true, cwd: "/" });
  try {
    for (const command of ["qpdf --empty in.pdf", "qpdf in.pdf --show-npages", "qpdf in.pdf out.pdf", "qpdf out.pdf --show-npages"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, command.endsWith("--show-npages") ? "0\n" : "", ""]);
    }
  } finally { await shell.dispose(); }
});
