import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createBiffWriter } from "@poe-code/spreadsheet-format-xls/biff";
import { biffNode } from "@poe-code/spreadsheet-format-xls/biff-metadata";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readXlsx } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli, readZipArchiveEntries } from "./index.js";

// Reduced BIFF fixture from Apache POI's 12843-1.xls (Apache-2.0).
// A1 contains normal "Date:", bold "91 ", normal "Year06 M17".
const input = new Uint8Array(readFileSync(new URL("./fixtures/rich-ascii.xls", import.meta.url)));
const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
let reference: Map<string, Uint8Array> | undefined;
for (const route of ["map", "command", "file"]) test(`preserves XLS rich bold in XLSX (${route})`, async () => {
  const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xls", input);
  const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.xls"];
  let stderr = "";
  const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
  const result = route === "map" ? await runSofficeCli(args, files) : route === "file"
    ? await runSofficeFileCli(args, { filesystem:fs, ...io })
    : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: context.signal, stdin: toByteSource(""), ...io });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const output = route === "map" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
  const entries = readZipArchiveEntries(output);
  if (reference) assert.deepEqual(entries, reference);
  reference = entries;
  const cell = (await readXlsx(output, context)).sheets[0]!.cells[0]!;
  assert.deepEqual(cell.value, { kind: "string", value: "Date:91 Year06 M17" });
  assert.deepEqual(cell.richText?.map(run => [run.start, run.end, run.attributes.bold]), [[0, 5, 0], [5, 8, 1], [8, 18, 0]]);
  assert.deepEqual(route === "map" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
});

for (const bold of [0, 1]) test(`preserves uniform XLS font in XLSX (${bold})`, async () => {
  const bytes = await createBiffWriter(8)({ sheets: [{ id: "s", name: "Data", cells: [{ row: 0, column: 0,
    value: { kind: "string", value: "uniform" }, style: { gnumeric: biffNode("Style", {}, "", [biffNode("Font", { Bold: bold, Unit: 12 }, "Arial")]) }
  }] }] }, [], context);
  const files = new Map([["/uniform.xls", bytes]]);
  const result = await runSofficeCli(["--convert-to", "xlsx", "/uniform.xls"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const cell = (await readXlsx(files.get("/uniform.xlsx")!, context)).sheets[0]!.cells[0]!;
  assert.deepEqual(cell.value, { kind: "string", value: "uniform" });
  assert.equal(cell.richText, undefined);
  assert.equal(metadataNode(cell.style!.gnumeric)!.children.find(child => child.name === "Font")!.attributes.Bold, String(bold));
});
