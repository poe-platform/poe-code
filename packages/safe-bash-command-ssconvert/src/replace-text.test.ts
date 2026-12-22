import { expect, it, vi } from "vitest";
import { Volume } from "memfs";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createEngine } from "./engine.js";
import { runCommand } from "./cli.js";
import { createSyncSsconvertEvaluator } from "./sync.js";
import { builtInDirectContextExecutors } from "safe-bash-contracts/runtime-control";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const encoder = new TextEncoder(), decoder = new TextDecoder();
const source = createStoredZipArchive({
  "[Content_Types].xml": encoder.encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
  "xl/worksheets/sheet1.xml": encoder.encode(`<worksheet xmlns="${ns}"><sheetData/><headerFooter><oddHeader>&amp;CMira Vale confidential</oddHeader></headerFooter></worksheet>`),
  "xl/workbook.xml": encoder.encode(`<workbook xmlns="${ns}"><sheets/></workbook>`),
  "custom/keep.bin": Uint8Array.of(1, 2, 255)
});
it("leaves replacement to the asynchronous engine instead of silently using the synchronous converter", () => {
  const execute = async () => ({ exitCode: 0 });
  builtInDirectContextExecutors.add(execute);
  const evaluate = createSyncSsconvertEvaluator({ read: readZipArchiveEntries, write: createStoredZipArchive });
  const read = vi.fn(() => encoder.encode("Mira Vale\n")), write = vi.fn(() => true);
  try {
    expect(evaluate(execute, ["--replace-text=Mira Vale", "--replacement=Reviewer 7", "in.csv", "out.csv"], undefined, read, write)).toBeUndefined();
    expect(read).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  } finally { builtInDirectContextExecutors.delete(execute); }
});
it("replaces XLSX print text through both the public engine and command without losing unknown parts", async () => {
  for (const command of [false, true]) {
    const volume = Volume.fromJSON({}); volume.writeFileSync("/in.xlsx", source);
    const engine = createEngine({ filesystem: {
      async read(uri) { return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; },
      async write(uri, bytes) { volume.writeFileSync(uri, bytes); }
    } });
    let stderr = "";
    const operation = { signal: new AbortController().signal, stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } } };
    try {
      const result = command ? await runCommand(["--replace-text", "Mira Vale", "--replacement", "Reviewer 7", "/in.xlsx", "/out.xlsx"], engine, operation)
        : await engine.replaceText({ input: { kind: "resource", uri: "/in.xlsx" }, destination: { kind: "resource", uri: "/out.xlsx" },
          search: "Mira Vale", replacement: "Reviewer 7", importType: "Gnumeric_Excel:xlsx" }, operation);
      expect(stderr).toBe(""); expect(result.exitCode).toBe(0);
      const parts = readZipArchiveEntries(new Uint8Array(volume.readFileSync("/out.xlsx") as Uint8Array));
      expect(decoder.decode(parts.get("xl/worksheets/sheet1.xml"))).toContain("&amp;CReviewer 7 confidential");
      expect(parts.get("custom/keep.bin")).toEqual(Uint8Array.of(1, 2, 255));
      expect(new Uint8Array(volume.readFileSync("/in.xlsx") as Uint8Array)).toEqual(source);
    } finally { await engine.dispose(); }
  }
});

it.each([
  ["--replace-text=Name"], ["--replacement=Reviewer"],
  ["--replace-text=Name", "--replacement=Reviewer", "--recalc"],
  ["--replace-text=Name", "--replacement=Reviewer", "--set=A1=2"],
  ["--replace-text=Name", "--replacement=Reviewer", "-T", "Gnumeric_Excel:xlsx"]
])("refuses incomplete or conflicting replacement options before reading: %j", async (...args) => {
  const read = vi.fn(async () => []), write = vi.fn(async () => {});
  const engine = createEngine({ filesystem: { read, write } });
  try {
    const result = await runCommand([...args, "/in.xlsx", "/out.xlsx"], engine, {
      signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} }
    });
    expect(result.exitCode).toBe(1); expect(read).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  } finally { await engine.dispose(); }
});
