import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readBiff } from "@poe-code/spreadsheet-format-xls/biff";
import { biffNode } from "@poe-code/spreadsheet-format-xls/biff-metadata";
import { writeBiffStream } from "@poe-code/spreadsheet-format-xls/biff-write";
import { writeCfb, BiffOutput, words } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries } from "./index.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const names = ["EXPENSES", "EmailXpenC", "ExpenseTypes", "Receipt images"];
async function control(withPictures: boolean): Promise<Uint8Array> {
  const workbook = await writeBiffStream({ sheets: names.map((name, index) => ({ id: name, name,
    cells: index === 3 ? [] : [{ row: 0, column: 0, value: { kind: "number" as const, value: index + 1 } }],
    ...(index === 0 ? { unsupportedRecords: [{ source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained" as const,
      data: biffNode("Objects", {}, "", [biffNode("CellComment", { ObjectBound: "A1", Author: "Reviewer", Text: "Keep this comment" })]) }] } : {})
  })) }, 8, false, context);
  const objects = new BiffOutput(context, 8224);
  // Drawing scaffolding alone is not a picture. Four FtCmo picture objects are
  // the only content on the last sheet, as in the real expense workbook.
  objects.record(0xec);
  for (let id = 209; id <= 212; id++) {
    objects.record(0x5d, words(0x15, 18, withPictures ? 8 : 0, id, 0, 0, 0, 0, 0, 0, 0, 0, 0));
  }
  const stream = Buffer.concat([workbook.subarray(0, -4), objects.finish(), workbook.subarray(-4)]);
  return writeCfb(new Map([["Workbook", stream]]), context);
}

for (const route of ["command", "async"] as const) for (const format of ["html", "xlsx"] as const) for (const pictures of [true, false]) for (const existing of [true, false]) {
  test(`XLS worksheet pictures (${route}, ${format}, pictures=${pictures}, existing=${existing})`, async () => {
    const input = await control(pictures), before = input.slice();
    const path = `/out/input.${format}`, saved = new TextEncoder().encode("existing destination");
    const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input); await mkdirFusePath(fs, "/out");
    if (existing) { files.set(path, saved); await writeFuseFile(fs, path, saved); }
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xls"];
    let stderr = "", stdout = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: context.signal,
      stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    const diagnostic = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, pictures ? 1 : 0, diagnostic);
    if (pictures) {
      assert.ok(diagnostic.includes("Unsupported BIFF worksheet pictures"), diagnostic);
      assert.equal("stdout" in result ? result.stdout : stdout, "");
      if (route === "async") assert.deepEqual(files.get(path), existing ? saved : undefined);
      else {
        assert.deepEqual((await readFuseDirectory(fs, "/out")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type })), existing ? [{ name: `input.${format}`, type: "file" }] : []);
        if (existing) assert.deepEqual(await readFuseFile(fs, path), saved);
      }
    } else {
      assert.equal(diagnostic, "");
      const output = route === "async" ? files.get(path)! : await readFuseFile(fs, path);
      if (format === "xlsx") {
        const entries = readZipArchiveEntries(output);
        assert.ok([...entries.keys()].some(name => name.startsWith("xl/comments")), "comments survive XLSX conversion");
      } else assert.ok(new TextDecoder().decode(output).includes("Receipt images"));
    }
    assert.deepEqual(input, before);
    assert.deepEqual(route === "async" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), before);
  });
}

test("XLS exposes four picture losses on its otherwise empty receipt sheet", async () => {
  const original = await control(true);
  for (const input of [original, { size: original.length, async read(offset: number, length: number) { return original.subarray(offset, offset + length); } }]) {
    const diagnostics: string[] = [];
    const book = await readBiff(input, { ...context, async diagnostic(d) { diagnostics.push(d.code); } });
    assert.equal(book.sheets[3]!.unsupportedRecords?.filter(record => record.kind === "worksheet-picture").length, 4);
    assert.ok(diagnostics.includes("biff-picture-loss"));
  }
});

for (const route of ["command", "async"] as const) test(`XLS pictures retain all four cell-only CSV sheets (${route})`, async () => {
  const outputs: Uint8Array[][] = [];
  for (const input of [await control(true), await control(false)]) {
    const before = input.slice(), files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    const args = ["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,-1", "/input.xls"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: context.signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const sheets = [];
    for (const name of ["EXPENSES", "EmailXpenC", "ExpenseTypes", "Receipt images"]) {
      const path = `/input-${name}.csv`;
      sheets.push(route === "async" ? files.get(path)! : await readFuseFile(fs, path));
    }
    assert.deepEqual(sheets.map(bytes => new TextDecoder().decode(bytes)), ["1\n", "2\n", "3\n", "\n"]);
    assert.deepEqual(input, before);
    outputs.push(sheets);
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
