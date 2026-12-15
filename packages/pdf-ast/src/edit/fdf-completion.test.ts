import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import { PdfFileSource } from "../source.js";
import { parseFormDataBytes } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";

const prefix = "%FDF-1.2\n1 0 obj << /FDF << /Fields [2 0 R 3 0 R] >> >> endobj\n2 0 obj << /T (answer) /V (NEW) >> endobj\n3 0 obj ";
for (const retained of [false, true]) {
  it.each([
    "<< /T (control) /V (CH",
    "<< /T (control) /V (CHANGED)",
    "<< /T (control) /V [(CHANGED)",
    "<< /T (control) /V <4348",
    "<< /T (control) /V (nested(unclosed)\n>>",
    "<< /T (control) /V (CHANGED) ]",
    "<< /T (control) /V >>",
    "<< /T (control) /V (escaped\\)",
  ])(`rejects incomplete FDF before returning earlier fields (retained=${retained}): %s`, async tail => {
    const bytes = new TextEncoder().encode(prefix + tail);
    if (!retained) { expect(() => parseFormDataBytes(bytes)).toThrow(/FDF/); return; }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 7 });
    const rows = parseRetainedFormData(source, { fs, directory: "/scratch" });
    try { await expect(rows.next()).rejects.toThrow(/FDF/); }
    finally { await rows.return(undefined); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}

it("preserves complete compact FDF with nested and escaped strings", async () => {
  const bytes = new TextEncoder().encode(prefix + String.raw`<< /T (control) /V (nested(value) \(escaped\) \\) >> endobj`);
  const expected = [["answer", ["NEW"]], ["control", ["nested(value) (escaped) \\"]]];
  expect([...parseFormDataBytes(bytes)]).toEqual(expected);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 7 });
  try {
    const rows = [];
    for await (const row of parseRetainedFormData(source, { fs, directory: "/scratch" })) rows.push([row.name, row.value]);
    expect(rows).toEqual(expected);
  } finally { await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
