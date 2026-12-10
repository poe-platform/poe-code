import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

// Reduced from openpreserve/format-corpus, commit 366f068cec399d0cdfd61fa473de3ab6dc858098,
// jhove-errors/PDF-HUL-149/Berhe et al-2019-PlosOne.pdf, page 12.
// Retains the embedded Helvetica font and its spacing-acute ToUnicode mapping.
for (const spaced of [false, true]) for (const flags of [[], ["-raw"], ["-layout"], ["-bbox"], ["-bbox-layout"]]) {
  test(`${spaced ? "spacing" : "overlaid"} acute survives command and SDK extraction ${flags.join(" ")}`, async () => {
    let bytes = await readFile(new URL("./fixtures/overlaid-acute.pdf", import.meta.url));
    if (spaced) {
      const document = PdfDocument.load(bytes);
      document.getPage(0).setRawContentStream("q 8 0 0 8 200 400 cm BT /F0 1 Tf -0.005 Tc (Mede) Tj 0 Tc 3.0 0.0283 Td (\\302) Tj -0.005 Tc 0.4323 -0.0283 Td (cins) Tj ET Q");
      bytes = Buffer.from(document.save());
    }
    const original = bytes.slice(), args = [...flags, "/input.pdf", "-"];
    const sync = extractPdfToTextBytes(bytes, flags);
    const asyncResult = await runPdftotextCli(args, new Map([["/input.pdf", bytes]]));
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", bytes);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const argumentValues = createCommandArguments(args);
    const command = await createPdftotextCommand().execute({
      command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
      stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
    });
    assert.equal(command.exitCode, 0, Buffer.concat(stderr).toString());
    for (const result of [sync, asyncResult]) assert.equal(result.exitCode, 0, result.stderr);
    for (const output of [sync.output, asyncResult.output, Buffer.concat(stdout).toString()]) {
      if (flags.some(flag => flag.startsWith("-bbox"))) {
        if (spaced) { assert.ok(output.includes(">Mede</word>"), output); assert.ok(output.includes(">´cins</word>"), output); }
        else assert.ok(output.includes('<word xMin="200.000000" yMin="386.240000" xMax="233.712800" yMax="393.440000">Mede\u0301cins</word>'), output);
      } else assert.equal(output.trim(), spaced ? "Mede ´cins" : "Mede\u0301cins");
    }
    assert.deepEqual(bytes, original);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
