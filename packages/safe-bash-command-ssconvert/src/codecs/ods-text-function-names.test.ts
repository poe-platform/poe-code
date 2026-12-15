import { readFile } from "node:fs/promises";
import { Volume } from "memfs";
import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { createEngine, runCommand } from "../index.js";

const formulas = [
  'LEFT([.A2];3)', 'RIGHT([.A2];2)', 'MID([.A2];2;3)', 'REPLACE([.A2];2;2;&quot;XY&quot;)',
  'FIND(&quot;b&quot;;[.A2])', 'SEARCH(&quot;B&quot;;[.A2])', 'SUBSTITUTE([.A2];&quot;ab&quot;;&quot;Q&quot;)',
  'LOWER([.A2])', 'UPPER([.A2])', 'EXACT([.A2];&quot;abCabc&quot;)', 'CHAR(65)', 'LEN([.A2])'
];

// Original synthetic XLSX inputs have zero caches. Recorded results agree with
// Gnumeric 1.12.56 and LibreOffice 24.2.7.2, including supplementary Unicode text.
it.each([
  ["csv-text-functions-direct.xlsx", ["abC", "bc", "bCa", "aXYabc", 2, 2, "QCQc", "abcabc", "ABCABC", true, "A", 6]],
  ["csv-text-unicode-direct.xlsx", ["abC", "bć", "bC🧪", "aXY🧪abć", 2, 2, "QC🧪Qć", "abc🧪abć", "ABC🧪ABĆ", false, "A", 7]]
] as const)("ssconvert exports standard OpenFormula text names from %s using published formats", async (filename, expected) => {
  const volume = Volume.fromJSON({ "/input.xlsx": await readFile(new URL(`../fixtures/ods-text-functions/${filename}`, import.meta.url)) });
  const engine = createEngine({ filesystem: {
    async read(uri) { return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; },
    async write(uri, bytes) { volume.writeFileSync(uri, bytes); }
  } });
  const signal = new AbortController().signal;
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    expect(await runCommand(["--recalc", "/input.xlsx", "/output.ods"], engine, {
      signal, stdout: { async write(bytes) { stdout.push(bytes); } },
      stderr: { async write(bytes) { stderr.push(bytes); } }
    })).toMatchObject({ exitCode: 0 });
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
    const bytes = new Uint8Array(volume.readFileSync("/output.ods") as Uint8Array);
    const zip = createZipCodec();
    const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
      maxMembers: 20, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
    const archive = await zip.readZipArchive(bytes, limits, signal);
    let xml = "";
    for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "content.xml")!, limits, signal))
      xml += new TextDecoder().decode(chunk);
    for (const formula of formulas) expect(xml).toContain(`table:formula="of:=${formula}"`);
    expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.");
    const book = await engine.readWorkbook({ kind: "stream", filename: "output.ods", source: [bytes] }, {}, { signal });
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.cachedResult))
      .toEqual(expected.map(value => ({ kind: typeof value, value })));
  } finally { await engine.dispose(); }
});
