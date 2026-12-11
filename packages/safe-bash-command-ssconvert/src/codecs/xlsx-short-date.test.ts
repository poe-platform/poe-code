import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { Volume } from "memfs";
import { createZipCodec } from "@poe-code/office-package";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { createEngine } from "../engine.js";
import { runCommand } from "../cli.js";
import { readXlsx } from "./xlsx.js";
import { readGnumeric, writeGnumeric } from "./gnumeric.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 100000 } };

it.each(["original", "1900", "1904"] as const)("keeps short-date identity through ssconvert (%s)", async scenario => {
  let input = new Uint8Array(await readFile(new URL("../../../xlsx-ast/src/fixtures/short-date.xlsx", import.meta.url)));
  if (scenario !== "original") {
    const book = await readXlsx(input, context);
    const source = { ...book, dateSystem: scenario, sheets: [
      { ...book.sheets[0]!, cells: [...book.sheets[0]!.cells,
        { row: 1, column: 2, value: { kind: "number" as const, value: 45293 }, format: "m/d/yy" }] },
      { id: "discard", name: "Discard", cells: [] }
    ] };
    // Select the date worksheet via the Gnumeric intermediate used by callers.
    const intermediate = await readGnumeric(await writeGnumeric(source, [], context), context);
    input = new Uint8Array(await writeGnumeric({ ...intermediate,
      sheets: intermediate.sheets.filter(sheet => sheet.name !== "Discard").map(sheet => ({ ...sheet,
        cells: [...sheet.cells, { row: 4, column: 4, value: { kind: "number", value: 123 } }]
      })) }, [], context));
  }
  const filename = scenario === "original" ? "/input.xlsx" : "/input.gnumeric";
  const volume = Volume.fromJSON({ [filename]: Buffer.from(input) });
  const engine = createEngine({ codecs: [], environment: context.environment, limits: context.limits,
    filesystem: { async read(uri) { return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; },
      async write(uri, bytes) { volume.writeFileSync(uri, bytes); } } });
  const errors: string[] = [];
  try {
    const result = await runCommand([filename, "/output.xlsx"], engine, { ...context,
      stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } } });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors).toEqual([]);
    const bytes = new Uint8Array(volume.readFileSync("/output.xlsx") as Uint8Array);
    const roundtrip = await readXlsx(bytes, context);
    expect(roundtrip.dateSystem).toBe(scenario === "1904" ? "1904" : "1900");
    expect(roundtrip.sheets).toHaveLength(1);
    const cells = roundtrip.sheets[0]!.cells;
    for (const [column, format] of ["[$-f8f2]m/d/yy", "yyyy-mm-dd", ...(scenario === "original" ? [] : ["m/d/yy"])].entries())
      expect(cells.find(cell => cell.row === 1 && cell.column === column)).toMatchObject({ format, value: { kind: "number", value: 45293 } });
    if (scenario !== "original") expect(cells.find(cell => cell.row === 4 && cell.column === 4)?.value).toEqual({ kind: "number", value: 123 });
    // Reading our own output alone would hide a custom format with the same text.
    const zip = createZipCodec(), limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
      maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
    const archive = await zip.readZipArchive(bytes, limits, context.signal);
    let text = "";
    for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "xl/styles.xml")!, limits, context.signal))
      text += new TextDecoder().decode(chunk);
    const styles = parseXml(text);
    expect(styles.children.find(node => node.localName === "cellXfs")!.children
      .some(node => node.attributes.some(a => a.localName === "numFmtId" && a.value === "14"))).toBe(true);
    expect(text).not.toContain("f8f2");
  } finally { await engine.dispose(); }
});
