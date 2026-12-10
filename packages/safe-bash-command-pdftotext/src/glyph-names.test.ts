import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

function glyphPdf() {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  const names = ["Lslash", "lslash", "dotlessi", "Scedilla", "Gbreve", "alpha", "beta", "pi", "summation", "infinity", "lessequal", "arrowright", "Euro", "emdash"];
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F2: cosDict({
    Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Times-Roman"),
    Encoding: cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(65), ...names.map(name => cosName(name))]) }),
  }) }) }));
  dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    "BT /F2 12 Tf 72 700 Td (AB CDE FGH IJKL MN) Tj ET"
  ))));
  return doc.save();
}

for (const [flags, ending] of [[[], "\n\n"], [["-raw"], ""], [["-layout"], "\n"]] as const) {
  const expected = `Łł ıŞĞ αβπ ∑∞≤→ €—${ending}\f`;
  test(`extracts Adobe glyph names through the buffered API (${flags.join(" ")})`, async () => {
    const result = await runPdftotextCli([...flags, "input.pdf", "-"], new Map([["input.pdf", glyphPdf()]]));
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, expected);
  });

  test(`extracts Adobe glyph names through the retained shell command (${flags.join(" ")})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", glyphPdf());
    const args = createCommandArguments([...flags, "input.pdf", "-"]);
    const chunks: Uint8Array[] = [];
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(chunks).toString(), expected);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
