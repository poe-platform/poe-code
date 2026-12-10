import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes } from "./index.js";

it("keeps asymmetric report paragraphs ahead of a financial sidebar", async () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([960, 540]);
  const left = ["We reiterate our EUR 8.00 target price and Accumulate", "rating with returns supported by earnings", "thanks to earnings growth and the dividend."];
  const middle = ["pressures due to the guidance and outlook", "Our forecast for 2026-", "2027 increased after the report."];
  const sidebar = ["EUR 10", "EUR 11", "EUR 12"];
  for (let row = 0; row < left.length; row++) {
    for (const [x, text] of [[27, left[row]!], [335, middle[row]!], [670, sidebar[row]!]] as const) {
      page.drawText(text, { x, y: 480 - row * 14, size: 10 });
    }
  }
  const expected = [left, [middle[0], "Our forecast for 20262027 increased after the report."], sidebar].map(lines => lines.join("\n")).join("\n\n") + "\n\n\f";
  const bytes = doc.save();
  const direct = extractPdfToTextBytes(bytes, []);
  assert.equal(direct.exitCode, 0);
  assert.equal(direct.stderr, "");
  assert.equal(direct.output, expected);

  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/report.pdf", bytes);
  const args = createCommandArguments(["/report.pdf", "-"]);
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
