import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { parseFormDataBytes } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";

for (const retained of [false, true]) {
  it.each([
    ["<value>FIRST</value>", "<value>SECOND</value>", ["SECOND"]],
    ["<value>SECOND</value>", "<value>FIRST</value>", ["FIRST"]],
    ["<value>OLD</value>", "<value>CA</value><value>A,B</value>", ["CA", "A,B"]],
    ["<value>OLD</value>", "<value/>", []],
    ["<value>OLD</value>", "<value></value><value>café &amp; é</value>", ["café & é"]],
    ["<value>OLD</value>", "", ["OLD"]],
  ])(`replaces duplicate XFDF entries (retained=${retained}): %s / %s`, async (first, second, expected) => {
    const bytes = new TextEncoder().encode(`<xfdf><fields><field name="parent"><field name="answer">${first}</field><field name="answer">${second}</field></field></fields></xfdf>`);
    const entries = [["parent.answer", expected]];
    if (!retained) { expect([...parseFormDataBytes(bytes)]).toEqual(entries); return; }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 7 });
    try {
      const rows = [];
      for await (const row of parseRetainedFormData(source, { fs, directory: "/scratch" })) rows.push([row.name, row.value]);
      expect(rows).toEqual(entries);
    } finally { await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
