import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createRustWasmBash} from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-selection-parity.json", import.meta.url), "utf8"));
for (const fixture of fixtures) test(`qpdf primary trailer selection match qualified expectations: ${fixture.name}/${fixture.args.join(" ")}`, async () => {
  const bytes = Buffer.from(fixture.pdf, "base64");
  const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes, "/out.pdf": "KEEP"}});
  // Native overrides are qualified against QPDF 12.4.2; other cases retain their original oracle.
  const expected = fixture.native ?? fixture;
  try {
    const result = await shell.exec("qpdf " + fixture.args.join(" "));
    assert.deepEqual([result.exitCode, result.stderr, Buffer.from(result.stdoutBytes)],
      [expected.status, expected.stderr, Buffer.from(expected.stdout, "base64")]);
    assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
    if (expected.status !== 2 && fixture.outputPages !== undefined) {
      const output = await shell.exec("qpdf out.pdf --show-npages");
      assert.deepEqual([output.exitCode, output.stdout, output.stderr], [0, `${fixture.outputPages}\n`, ""]);
    }
    if (expected.status === 2) assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), new TextEncoder().encode("KEEP"));
  } finally {await shell.dispose();}
});

// Native QPDF 11.9.0/12.4.2: recovery exits 3; its copy reopens with one page.
test("qpdf recovers a dangling final trailer root for count and copy", async () => {
  const bytes = Buffer.from(fixtures.find(fixture => fixture.name === "missing").pdf, "base64");
  const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes, "/out.pdf": "KEEP"}});
  try {
    for (const command of ["qpdf in.pdf --show-npages", "qpdf in.pdf out.pdf"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 3, result.stderr);
      assert.equal(result.stdout, command.endsWith("--show-npages") ? "1\n" : "");
      assert.ok(result.stderr.includes("cross-reference table"));
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
    }
    const result = await shell.exec("qpdf out.pdf --show-npages");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1\n", ""]);
  } finally { await shell.dispose(); }
});

// An existing xref must remain authoritative; a scan cannot invent a catalog.
test("qpdf keeps unavailable catalogs fatal without changing input or output", async () => {
  const strict = JSON.parse(readFileSync(new URL("../tests/fixtures/strict-catalogs.json", import.meta.url), "utf8"));
  const validXrefs = ["missing", "dangling"].map(name => Buffer.from(strict.cases[name].pdf, "base64"));
  const unrecoverable = Buffer.from("%PDF-1.4\n1 0 obj << /Title (No catalog) >> endobj\ntrailer << /Root 9 0 R >>\n");
  for (const bytes of [...validXrefs, unrecoverable]) {
    const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes, "/out.pdf": "KEEP"}});
    try {
      for (const command of ["qpdf in.pdf --show-npages", "qpdf in.pdf out.pdf"]) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 2, result.stderr);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes("unable to find /Root dictionary"));
        assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
        assert.equal(new TextDecoder().decode(await readFuseFile(shell.fs, "/out.pdf")), "KEEP");
      }
    } finally { await shell.dispose(); }
  }
});

for (const kind of ["strict", "recovered"]) {
  for (const valid of [false, true]) test(`qpdf secondary numeric Root: ${kind}/${valid ? "control" : "invalid"}`, async () => {
    const original = readFileSync(new URL(`../tests/fixtures/qpdf-numeric-root-${kind}.pdf`, import.meta.url));
    const bytes = valid ? Buffer.from(original.toString().replace("/Root 9 0 R", "/Root 1 0 R")) : original;
    const shell = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes, "/out.pdf": "KEEP"}});
    try {
      const result = await shell.exec("qpdf --empty --pages in.pdf 1 -- out.pdf");
      assert.equal(result.exitCode, valid ? (kind === "recovered" ? 3 : 0) : 2, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr.includes("internal error"), false);
      assert.equal(result.stderr.includes("operation succeeded"), valid && kind === "recovered");
      assert.equal(result.stderr.includes("WARNING: in.pdf"), kind === "recovered");
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
      if (valid) {
        const pages = await shell.exec("qpdf out.pdf --show-npages");
        assert.deepEqual([pages.exitCode, pages.stdout, pages.stderr], [0, "1\n", ""]);
      } else {
        assert.ok(result.stderr.endsWith("qpdf: in.pdf: unable to find /Root dictionary\n"), result.stderr);
        assert.equal(new TextDecoder().decode(await readFuseFile(shell.fs, "/out.pdf")), "KEEP");
      }
    } finally { await shell.dispose(); }
  });
}

import "./qpdf-catalog-selection.wasm.test.mjs";
