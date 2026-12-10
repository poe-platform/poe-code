import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readCfb, readBiffRecords } from "@poe-code/spreadsheet-format-xls/biff-binary";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries } from "./index.js";

// Apache POI (Apache-2.0), test-data/spreadsheet/46515.xls,
// revision 52401ba0d834014c098a60873f24022ee401df3f.
const original = readFileSync(new URL("./fixtures/46515.xls", import.meta.url));
assert.equal(createHash("sha256").update(original).digest("hex"), "310ec282c1fb1256a6cd79e6ac249d8281dab3a1e26b769b8380b3df1cf76893");

for (const route of ["buffered", "command"]) for (const renamed of [false, true]) {
  for (const format of ["pdf", "xlsx"]) for (const existing of [false, true]) {
    test(`XLS ActiveX control fails without losing output (${route}, renamed=${renamed}, ${format}, existing=${existing})`, async () => {
      const input = renamed ? renameControl() : new Uint8Array(original);
      const output = `/out/input.${format}`, saved = new TextEncoder().encode("existing output");
      const files = new Map<string, Uint8Array>([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xls", input);
      await mkdirFusePath(fs, "/out");
      if (existing) { files.set(output, saved); await writeFuseFile(fs, output, saved); }
      const args = ["--convert-to", format, "--outdir", "/out", "/input.xls"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 1);
      assert.ok(("stderr" in result ? result.stderr : stderr).includes("Unsupported BIFF ActiveX"));
      if (existing) assert.deepEqual(route === "buffered" ? files.get(output) : await readFuseFile(fs, output), saved);
      else if (route === "buffered") assert.equal(files.has(output), false);
      else assert.deepEqual(await readFuseDirectory(fs, "/out"), []);
      assert.deepEqual(route === "buffered" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
    });
  }
}

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
function renameControl(): Uint8Array {
  const streams = new Map(readCfb(original, context));
  const workbook = Buffer.from(streams.get("Workbook")!);
  const name = Buffer.from("CheckBox1", "utf16le"), offset = workbook.indexOf(name);
  assert.ok(offset >= 0);
  workbook.set(Buffer.from("QABox0001", "utf16le"), offset);
  streams.set("Workbook", workbook);
  return writeCfb(streams, context);
}

function withoutControl(): Uint8Array {
  const streams = new Map(readCfb(original, context)), workbook = streams.get("Workbook")!;
  const records = readBiffRecords(workbook, context);
  const removed = records.filter(record => [0xeb, 0xec, 0x5d].includes(record.opcode));
  assert.equal(removed.length, 3);
  const chunks = records.filter(record => !removed.includes(record)).map(record => {
    const bytes = workbook.slice(record.offset, record.offset + 4 + record.data.bytes.length);
    if (record.opcode === 0x85) {
      const view = new DataView(bytes.buffer), offset = view.getUint32(4, true);
      view.setUint32(4, offset - removed.filter(item => item.offset < offset)
        .reduce((total, item) => total + 4 + item.data.bytes.length, 0), true);
    }
    return bytes;
  });
  streams.set("Workbook", Buffer.concat(chunks));
  streams.delete("Ctls");
  return writeCfb(streams, context);
}

for (const route of ["buffered", "command"]) for (const format of ["xlsx", "pdf", "csv"]) {
  test(`control-free XLS still converts (${route}, ${format})`, async () => {
    const input = withoutControl(), files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    const args = ["--convert-to", format, "/input.xls"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "buffered" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    if (format === "xlsx") {
      const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/workbook.xml"));
      for (const name of ["PK Parameters", "Structure"]) assert.ok(xml.includes(`name="${name}"`));
    } else assert.ok(output.length > 0);
  });
}

for (const route of ["buffered", "command"]) for (const selector of ["0", "-1"]) {
  test(`ActiveX XLS retains cell-only CSV conversion (${route}, sheet=${selector})`, async () => {
    const files = new Map([["/input.xls", new Uint8Array(original)]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", original);
    const args = ["--convert-to", `csv:Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,${selector}`, "/input.xls"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    for (const path of selector === "0" ? ["/input.csv"] : ["/input-PK Parameters.csv", "/input-Structure.csv"]) {
      const bytes = route === "buffered" ? files.get(path) : await readFuseFile(fs, path);
      assert.equal(new TextDecoder().decode(bytes), "\n");
    }
  });
}
