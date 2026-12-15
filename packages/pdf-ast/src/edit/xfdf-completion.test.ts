import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import { PdfFileSource } from "../source.js";
import { parseFormDataBytes } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";

const prefix = '<xfdf><fields><field name="answer"><value>NEW</value></field>';
for (const retained of [false, true]) {
  it.each([
    '<field name="control"><value>CH',
    '<field name="x"><value>unclosed <field name="y"><value>two</value></field>',
    '',
    '</fields>',
    '</fields></xfdf',
    '<!--unfinished',
    '<?unfinished',
    '<![CDATA[unfinished',
    '</fields></xfdf><!--unfinished',
  ])(`rejects incomplete XFDF before returning earlier fields (retained=${retained}): %s`, async tail => {
    const bytes = new TextEncoder().encode(prefix + tail);
    if (!retained) { expect(() => parseFormDataBytes(bytes)).toThrow(/XFDF/); return; }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 7 });
    const rows = parseRetainedFormData(source, { fs, directory: "/scratch" });
    try { await expect(rows.next()).rejects.toThrow(/XFDF/); }
    finally { await rows.return(undefined); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
