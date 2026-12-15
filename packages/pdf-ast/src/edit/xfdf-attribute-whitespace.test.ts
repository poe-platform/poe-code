import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { parseFormDataBytes } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";

const fields = [
  'field name="answer"',
  'field name = "answer"',
  'field\nname="answer"',
  "field\tname\t=\t'answer'",
  'field\r\nname\r\n=\r\n"answer"',
  'field surname="wrong" name = "answer"',
  `field note="name='wrong'" name = 'ans&#119;er'`,
  `field note='name="wrong" > still quoted'\tname = "answer"`,
  'field name = "answer" other="ignored"',
];

for (const route of ["buffered", "retained"]) {
  it.each(fields)(`${route} reads XML attribute boundaries: %s`, async field => {
    const bytes = new TextEncoder().encode(`<xfdf><fields><${field}><value\t>NEW &amp; exact</value></field></fields></xfdf>`);
    const expected = [["answer", ["NEW & exact"]]];
    if (route === "buffered") {
      expect([...parseFormDataBytes(bytes)]).toEqual(expected);
      return;
    }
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
}
