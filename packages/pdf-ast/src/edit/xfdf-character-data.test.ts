import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { parseFormDataBytes } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";

// The first six cases record XML/PDFtk Java results; the rest exercise XML boundaries.
const cases = [
  ["CDATA &lt;literal&gt; &amp; exact", "CDATA <literal> & exact"],
  ["<![CDATA[CDATA <literal> & exact]]>", "CDATA <literal> & exact"],
  ["A<![CDATA[&amp;]]>B&amp;C", "A&amp;B&C"],
  ["<![CDATA[before </value> after]]>", "before </value> after"],
  ["A<!--not part of text-->B", "AB"],
  ["A<![CDATA[]]>B", "AB"],
  ["é&#x1F600;<![CDATA[漢 &amp;]]>&#10;", "é😀漢 &amp;\n"],
  ["A<!-- </value><field name='fake'><value> -->B", "AB"],
  ["<![CDATA[</x:value>]]>", "</x:value>"],
  ["<!--only a comment--><![CDATA[]]>", ""],
];

for (const route of ["buffered", "retained"]) {
  it.each(cases)(`${route} concatenates XFDF character data: %s`, async (content, expected) => {
    for (const prefix of ["", "x:"]) {
      const bytes = new TextEncoder().encode(`<${prefix}xfdf xmlns${prefix ? ":x" : ""}="http://ns.adobe.com/xfdf/"><${prefix}fields><${prefix}field name="parent"><${prefix}field name="notes"><${prefix}value>${content}</${prefix}value><${prefix}value>second</${prefix}value></${prefix}field></${prefix}field></${prefix}fields></${prefix}xfdf>`);
      const entries = [["parent.notes", [...(expected ? [expected] : []), "second"]]];
      if (route === "buffered") {
        expect([...parseFormDataBytes(bytes)]).toEqual(entries);
        continue;
      }
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
      const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 7 });
      try {
        const rows = [];
        for await (const row of parseRetainedFormData(source, { fs, directory: "/scratch" })) rows.push([row.name, row.value]);
        expect(rows).toEqual(entries);
      } finally { await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  });
}

it("skips comment markup outside field values", () => {
  const bytes = new TextEncoder().encode('<xfdf><fields><!-- > <field name="fake"><value>wrong</value></field> --><field name="notes"><value>right</value></field></fields></xfdf>');
  expect([...parseFormDataBytes(bytes)]).toEqual([["notes", ["right"]]]);
});

it("reads XFDF delimiters across retained backing boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const opening = '<xfdf><fields><field name="notes"><value>';
  const padding = "a".repeat(4094 - opening.length);
  const xml = `${opening}${padding}<![CDATA[${"é".repeat(4096)}&amp;</value>]]><!--${"- x".repeat(1500)}-->tail&amp;</value ></field></fields></xfdf>`;
  const bytes = new TextEncoder().encode(xml);
  const expected = [["notes", [`${padding}${"é".repeat(4096)}&amp;</value>tail&`]]];
  expect([...parseFormDataBytes(bytes)]).toEqual(expected);
  await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 17 });
  try {
    const rows = [];
    for await (const row of parseRetainedFormData(source, { fs, directory: "/scratch" })) rows.push([row.name, row.value]);
    expect(rows).toEqual(expected);
  } finally { await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("cancels and releases retained storage while scanning character-data nodes", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const xml = `<xfdf><fields><field name="notes"><value>${"<![CDATA[x]]><!--ignored-->".repeat(512)}</value></field></fields></xfdf>`;
  await writeFuseFile(fs, "/input", new TextEncoder().encode(xml));
  const source = await PdfFileSource.open(fs, "/input");
  const controller = new AbortController(), reason = new Error("cancel XFDF parsing");
  const timer = setTimeout(() => controller.abort(reason), 0);
  const rows = parseRetainedFormData(source, { fs, directory: "/scratch" }, { signal: controller.signal });
  try { await expect(rows.next()).rejects.toBe(reason); }
  finally { clearTimeout(timer); await rows.return(undefined); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
