import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const input = readFileSync(new URL("../../safe-bash-command-qpdf/src/fixtures/encryption-order-plain.pdf", import.meta.url));

test("qpdf print permissions match original QPDF without changing document permissions", async () => {
  const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input } });
  const original = PdfDocument.load(input);
  try {
    // Permission masks and printing reports recorded with original QPDF 11.9.0.
    for (const [flags, mask] of [
      ["", -4],
      ["--print=full", -4],
      ["--print=low", -2052],
      ["--print=none", -2056],
      ["--print=none --extract=n", -2072],
      ["--print=none --print=full", -4],
      ["--print=none --print=low", -2052],
      ["--print=low --print=none", -2056],
      ["--print=low --modify=all", -2052],
      ["--modify=none --print=low", -3372],
      ["--modify=none --print=low --modify=all", -2052],
    ]) {
      const result = await shell.exec(`qpdf in.pdf --encrypt reader owner 256 ${flags} -- out.pdf`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""], flags);
      const output = await readFuseFile(shell.fs, "/out.pdf");
      for (const password of ["reader", "owner"]) {
        // Use the independent TypeScript PDF reader to authenticate and inspect /P.
        const pdf = PdfDocument.load(output, { password });
        assert.equal(dictGet(pdf.cos.resolveDict(pdf.cos.encryptRef), "P").value, mask, flags);
        const permissions = pdf.cos.encryption.permissions;
        assert.equal(permissions.print, (mask & 4) !== 0, flags);
        assert.equal(permissions.printHighRes, (mask & 2048) !== 0, flags);
        assert.equal(permissions.assemble, (mask & 1024) !== 0, flags);
        assert.equal(permissions.modify, (mask & 8) !== 0, flags);
        assert.equal(pdf.extractText(), original.extractText(), flags);
        assert.deepEqual(pdf.getMetadata(), original.getMetadata(), flags);
        assert.equal(pdf.getPages().length, original.getPages().length, flags);
      }
      const report = await shell.exec("qpdf out.pdf --password=owner --show-encryption");
      assert.deepEqual([report.exitCode, report.stderr], [0, ""], flags);
      for (const line of [
        `P = ${mask}`,
        `print low resolution: ${(mask & 4) ? "allowed" : "not allowed"}`,
        `print high resolution: ${(mask & 2048) ? "allowed" : "not allowed"}`,
        `modify document assembly: ${(mask & 1024) ? "allowed" : "not allowed"}`,
      ]) assert.ok(report.stdout.split("\n").includes(line), `${flags}: ${report.stdout}`);
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(input));
    }
  } finally {
    await shell.dispose();
  }
});

test("qpdf rejects invalid print permissions before publishing output", async () => {
  const sentinel = new TextEncoder().encode("KEEP");
  const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input } });
  try {
    for (const flags of ["--print=invalid", "--print=", "--print", "--print=LOW", "--print=invalid --print=full"]) {
      for (const destination of ["out.pdf", "--replace-input"]) {
        await writeFuseFile(shell.fs, "/out.pdf", sentinel);
        const result = await shell.exec(`qpdf in.pdf --encrypt reader owner 256 ${flags} -- ${destination}`);
        assert.equal(result.exitCode, 2, flags);
        assert.equal(result.stdout, "", flags);
        assert.ok(result.stderr.includes("--print must be given as --print={full,low,none}"), result.stderr);
        assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), sentinel);
        assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(input));
      }
    }
  } finally {
    await shell.dispose();
  }
});
