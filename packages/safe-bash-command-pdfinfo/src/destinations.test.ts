import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosNull, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

for (const mode of ["sync", "async", "retained"]) it(`prints sorted destination operands and Poppler columns (${mode})`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage();
  const page2 = doc.addPage();
  const root = doc.cos.resolveDict(doc.cos.rootRef)!;
  const dest = (kind: string, ...values: (number | null)[]) => cosArray([page.ref, cosName(kind), ...values.map(value => value === null ? cosNull() : doc.cos.allocateObject(cosNumber(value)))]);
  dictSet(root, "Dests", cosDict({ aaa: cosArray([page2.ref, cosName("Fit")]), zero: dest("XYZ", -1.5, 2.5, 0), named1: dest("FitH", 500), named2: cosDict({ D: dest("FitR", 1, 2, 3, 4) }) }));
  dictSet(root, "Names", cosDict({ Dests: cosDict({ Names: cosArray([
    cosString("chapter 1"), dest("XYZ", 72, 700, null),
    cosString("chapter 2"), dest("XYZ", null, 500, 1.5),
    cosString("fit"), dest("Fit"), cosString("fitv"), dest("FitV", 33),
    cosString("bound"), dest("FitB"), cosString("boundh"), dest("FitBH", null),
    cosString("boundv"), dest("FitBV", 22)
  ]) }) }));
  const bytes = doc.save();
  const expected = { exitCode: 0, stderr: "", stdout: 'Page  Destination                 Name\n' +
    '   1 [ FitB                    ] "bound"\n' +
    '   1 [ FitBH null              ] "boundh"\n' +
    '   1 [ FitBV   22              ] "boundv"\n' +
    '   1 [ XYZ   72  700 null      ] "chapter 1"\n' +
    '   1 [ XYZ null  500 1.50      ] "chapter 2"\n' +
    '   1 [ Fit                     ] "fit"\n' +
    '   1 [ FitV   33               ] "fitv"\n' +
    '   1 [ FitH  500               ] "named1"\n' +
    '   1 [ FitR    1    2    3    4] "named2"\n' +
    '   1 [ XYZ   -2    3 null      ] "zero"\n' +
    '   2 [ Fit                     ] "aaa"\n' };
  if (mode === "sync") return assert.deepEqual(inspectPdfBytes(bytes, ["-dests", "-"]), expected);
  if (mode === "async") return assert.deepEqual(await runPdfinfoCli(["-dests", "-"], new Map(), bytes), expected);
  const fs = createMemoryFuseFileSystem(); let stdout = "", stderr = "";
  const result = await createPdfinfoCommand().execute({
    command: "pdfinfo", args: ["-dests", "-"], cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected);
  assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
});

it("sorts multiple backed destination runs and cleans up after early return", async () => {
  const { sortedDestinations } = await import("./destinations.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* input() {
    for (let index = 129; index >= 0; index--) yield { name: String(index).padStart(3, "0"), target: { pageNumber: 1, kind: "Fit", operands: [] } };
  }
  const storage = { fs:fs, directory: "/scratch" }, signal = new AbortController().signal;
  const names = [];
  for await (const row of sortedDestinations(input(), storage, signal)) names.push(row.name);
  assert.deepEqual(names, Array.from({ length: 130 }, (_, index) => String(index).padStart(3, "0")));
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  for await (const row of sortedDestinations(input(), storage, signal)) { assert.equal(row.name, "000"); break; }
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
