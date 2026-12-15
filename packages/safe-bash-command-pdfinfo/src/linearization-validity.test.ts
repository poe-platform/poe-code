import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

// QPDF 12.4.2 linearization of libreoffice-writer.pdf, then a PyMuPDF 1.26.7
// incremental title update. Recorded Poppler Optimized results: yes, then no.
const valid = readFileSync(new URL("./fixtures/linearization/linearization-valid.pdf", import.meta.url));
const updated = readFileSync(new URL("./fixtures/linearization/linearization-updated.pdf", import.meta.url));
const stale = readFileSync(new URL("../../pdf-ast/src/fixtures/opf-web-capture.pdf", import.meta.url));
// Replace just the padded first object; all later object and xref offsets stay intact.
function dictionary(entries: string): Buffer {
  const input = Buffer.from(valid);
  const start = input.indexOf("<<"), end = input.indexOf("xref");
  const replacement = `<< ${entries} >>\nendobj\n`;
  input.write(replacement.padEnd(end - start, " "), start, end - start, "latin1");
  return input;
}

const cases: [string, Buffer, boolean][] = [
  ["original", valid, true], ["incremental update", updated, false], ["web capture", stale, false],
  ...["0", "-1", "(1)", "/One", "true", "null", "[]", "1 0 R"].map((marker): [string, Buffer, boolean] =>
    [`invalid marker ${marker}`, dictionary(`/Linearized ${marker} /L ${valid.length}`), false]),
  ...["0", "-1", "14752", "14754", "14753.5", "(14753)", "null"].map((length): [string, Buffer, boolean] =>
    [`invalid length ${length}`, dictionary(`/Linearized 1 /L ${length}`), false]),
  ["missing length", dictionary("/Linearized 1"), false],
  ["missing marker", dictionary(`/L ${valid.length}`), false],
  ["positive fractional marker", dictionary(`/Linearized 0.5 /L ${valid.length}`), true],
  ["positive future marker", dictionary(`/Linearized 2 /L ${valid.length}`), true],
];

for (const [name, input, optimized] of cases) it(`validates linearization: ${name}`, async () => {
  const original = Buffer.from(input);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  let stdout = "", stderr = "";
  const result = await createPdfinfoCommand().execute({
    command: "pdfinfo", args: ["in.pdf"], cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  for (const output of [{ ...result, stdout, stderr }, inspectPdfBytes(input)]) {
    assert.equal(output.exitCode, 0, output.stderr);
    assert.equal(output.stderr, "");
    assert.match(output.stdout, optimized ? /Optimized:\s+yes/ : /Optimized:\s+no/);
    if (name === "incremental update") assert.match(output.stdout, /Title:\s+Updated metadata/);
  }
  if (input === valid || input === updated) {
    assert.deepEqual(await runPdfinfoCli(["in.pdf"], new Map([["in.pdf", input]])), { ...result, stdout, stderr });
    assert.deepEqual(await runPdfinfoCli(["-"], new Map(), input), {
      ...result, stdout: stdout.replace(`${input.length} bytes`, "0 bytes"), stderr,
    });
  }
  assert.deepEqual(input, original);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), original);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
