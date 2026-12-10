import assert from "node:assert/strict";
import { it } from "node:test";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function odsFixture(): Uint8Array {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "META-INF/manifest.xml": encode('<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>'),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2"><office:body><office:spreadsheet>
      <table:table table:name="Data"><table:table-row>
        <table:table-cell office:value-type="string"><text:p>Name</text:p></table:table-cell>
        <table:table-cell office:value-type="string"><text:p>Amount</text:p></table:table-cell>
        <table:table-cell office:value-type="string"><text:p>Enabled</text:p></table:table-cell>
      </table:table-row><table:table-row>
        <table:table-cell office:value-type="string"><text:p>Łódź, "office"<text:line-break/>second</text:p></table:table-cell>
        <table:table-cell office:value-type="float" office:value="42.5"><text:p>42.5</text:p></table:table-cell>
        <table:table-cell office:value-type="boolean" office:boolean-value="true"><text:p>TRUE</text:p></table:table-cell>
      </table:table-row></table:table>
      <table:table table:name="Extras"><table:table-row><table:table-cell table:number-columns-repeated="27"/><table:table-cell office:value-type="string"><text:p>Column AB</text:p></table:table-cell></table:table-row></table:table>
    </office:spreadsheet></office:body></office:document-content>`)
  });
}

it("exports ODS as actual CSV with embedded line breaks, quoting and typed values", async () => {
  const source = odsFixture();
  const files = new Map([["/source.ods", source]]);
  const result = await runSofficeCli(["--convert-to", "csv", "--outdir", "/out", "/source.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(decode(files.get("/out/source.csv")!), 'Name,Amount,Enabled\n"Łódź, ""office""\nsecond",42.5,TRUE\n');
  assert.equal(files.get("/source.ods"), source);
});

for (const options of ["59,34,76,1,,0,true", "59,34,76,1"]) for (const route of ["async", "file"]) {
  it(`applies StarCalc CSV text quoting to ODS (${route}, ${options})`, async () => {
    const source = odsFixture(), files = new Map([["/source.ods", source]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/source.ods", source);
    const args = ["--convert-to", `csv:Text - txt - csv (StarCalc):${options}`, "/source.ods"];
    const result = await (route === "file" ? runSofficeFileCli(args, { filesystem:filesystem,
      stdout: { async write() {} }, stderr: { async write() {} } }) : runSofficeCli(args, files));
    assert.equal(result.exitCode, 0);
    const output = route === "file" ? await readFuseFile(filesystem, "/source.csv") : files.get("/source.csv")!;
    assert.equal(decode(output), '"Name";"Amount";"Enabled"\n"Łódź, ""office""\nsecond";42.5;TRUE\n');
  });
}

it("exports ODS as a readable XLSX workbook preserving types, sheets and column positions", async () => {
  const files = new Map([["/source.ods", odsFixture()]]);
  const result = await runSofficeCli(["--convert-to", "xlsx", "/source.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.xlsx")!;
  assert.deepEqual([...output.slice(0, 4)], [0x50, 0x4b, 3, 4]);
  const engine = createEngine({ formats: [xlsxFormat] });
  try {
    const book = await engine.readWorkbook({ kind: "stream", filename: "source.xlsx", source: [output] }, {}, { signal: new AbortController().signal });
    assert.deepEqual(book.sheets.map(sheet => sheet.name), ["Data", "Extras"]);
    assert.deepEqual(book.sheets[0]!.cells.filter(cell => cell.row === 1).map(cell => ({ ...cell.value })), [
      { kind: "string", value: 'Łódź, "office"\nsecond' }, { kind: "number", value: 42.5 }, { kind: "boolean", value: true }
    ]);
    assert.deepEqual(book.sheets[1]!.cells.filter(cell => cell.value.kind !== "blank").map(cell => [cell.column, { ...cell.value }]), [[27, { kind: "string", value: "Column AB" }]]);
  } finally { await engine.dispose(); }
});

it("uses the same ODS conversion in the shell command", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.ods", odsFixture());
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "csv", "/source.ods"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  assert.equal(result.exitCode, 0, stderr.map(decode).join(""));
  assert.equal(decode(await readFuseFile(fs, "/source.csv")), 'Name,Amount,Enabled\n"Łódź, ""office""\nsecond",42.5,TRUE\n');
  assert.ok(stdout.map(decode).join("").includes("using filter : Text - txt - csv (StarCalc)"));
});

it("preserves an existing destination when ODS conversion fails", async () => {
  const saved = encode("existing workbook");
  const files = new Map([["/broken.ods", createStoredZipArchive({ "content.xml": encode("<broken>") })], ["/broken.xlsx", saved]]);
  const result = await runSofficeCli(["--convert-to", "xlsx", "/broken.ods"], files);
  assert.notEqual(result.exitCode, 0);
  assert.equal(files.get("/broken.xlsx"), saved);
});

it("does not claim a synchronous ODS export succeeded with plain text in an XLSX file", () => {
  const saved = encode("existing workbook");
  const files = new Map([["/source.ods", odsFixture()], ["/source.xlsx", saved]]);
  const result = runSofficeCliSync(["--convert-to", "xlsx", "/source.ods"], files);
  assert.notEqual(result.exitCode, 0);
  assert.equal(files.get("/source.xlsx"), saved);
});

for (const timing of ["before", "during"] as const)
it(`honors cancellation ${timing} an async ODS conversion without publishing`, async () => {
  const saved = encode("existing workbook");
  const files = new Map([["/source.ods", odsFixture()], ["/source.xlsx", saved]]);
  const controller = new AbortController();
  const reason = new Error("conversion cancelled");
  if (timing === "before") controller.abort(reason);
  const conversion = runSofficeCli(["--convert-to", "xlsx", "/source.ods"], files, "/", { signal: controller.signal });
  if (timing === "during") controller.abort(reason);
  await assert.rejects(conversion, error => error === reason);
  assert.equal(files.get("/source.xlsx"), saved);
});

for (const format of ["csv", "xlsx"]) it(`uses caller storage and streaming publication for ODS to ${format}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.ods", odsFixture());
  const filesystem = fs;
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs:filesystem,
    ...createCommandArguments(["--convert-to", format, "/source.ods"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  assert.equal(result.exitCode, 0, stderr.map(decode).join(""));
  const output = await readFuseFile(fs, `/source.${format}`);
  if (format === "csv") assert.equal(decode(output), 'Name,Amount,Enabled\n"Łódź, ""office""\nsecond",42.5,TRUE\n');
  else {
    const engine = createEngine({ formats: [xlsxFormat] });
    try {
      const book = await engine.readWorkbook({ kind: "stream", filename: "result.xlsx", source: [output] }, {}, { signal: new AbortController().signal });
      assert.deepEqual(book.sheets.map(sheet => sheet.name), ["Data", "Extras"]);
      assert.equal(book.sheets[1]!.cells.find(cell => cell.value.kind === "string")?.column, 27);
    } finally { await engine.dispose(); }
  }
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.ods", `source.${format}`].sort());
});

for (const mode of ["malformed", "limit", "cancel", "publish"] as const) it(`retains ODS destination and cleans backing files on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  await writeFuseFile(fs, "/source.ods", mode === "malformed" ? createStoredZipArchive({ "content.xml": encode("<broken>") }) : odsFixture());
  await writeFuseFile(fs, "/source.csv", encode("saved"));
  const scratch=new Set<unknown>();let stages = 0, closed = 0, diagnostic = "";
  const filesystem = new Proxy(fs, {get(target,key){if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const entry=await target.createAnonymous!(...args);stages++;scratch.add(entry.fh);return entry;};
 if(key==="release")return async(...args:Parameters<typeof target.release>)=>{if(scratch.delete(args[1]))closed++;return target.release(...args);};
 if(key==="publish")return async(parent:Parameters<NonNullable<typeof target.publish>>[0],name:Uint8Array,chunks:AsyncIterable<Uint8Array>,options:Parameters<NonNullable<typeof target.publish>>[3])=>{
 if(mode==="publish")throw failure;
 const source=(async function*(){for await(const bytes of chunks){if(mode==="cancel")controller.abort(failure);yield bytes;}})();return target.publish!(parent,name,source,options);};
const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  const execution = runSofficeFileCli(["--convert-to", "csv", "/source.ods"], { filesystem:filesystem,
    signal: controller.signal, limits: mode === "limit" ? { maxOutputBytes: 100 } : {},
    stdout: { async write() {} }, stderr: { async write(bytes) { diagnostic += decode(bytes); } } });
  if (mode === "malformed") {
    assert.equal((await execution).exitCode, 1);
    assert.match(diagnostic, /conversion failed/);
  } else await assert.rejects(execution, error => mode === "limit" ? error instanceof RangeError : error === failure);
  assert.equal(decode(await readFuseFile(fs, "/source.csv")), "saved");
  assert.equal(closed, stages);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.csv", "source.ods"]);
});

it("retains ODS input and CSV output larger than the adapter cache", async () => {
  const fs = createMemoryFuseFileSystem(), text = "abcdef".repeat(180000);
  const source = createStoredZipArchive({ "content.xml": encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet>
    <table:table table:name="Data"><table:table-row><table:table-cell office:value-type="string"><text:p>${text}</text:p>
    </table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`) });
  await writeFuseFile(fs, "/source.ods", source);
  const scratch=new Set<unknown>();let reads = 0, writes = 0, opened = 0, closed = 0;
  const filesystem = new Proxy(fs, {get(target,key){if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const entry=await target.createAnonymous!(...args);opened++;scratch.add(entry.fh);return entry;};
if(key==="release")return async(...args:Parameters<typeof target.release>)=>{if(scratch.delete(args[1]))closed++;return target.release(...args);};if(key==="read")return async(...args:Parameters<typeof target.read>)=>{reads=Math.max(reads,args[3]);return target.read(...args);};
 if(key==="write")return async(...args:Parameters<NonNullable<typeof target.write>>)=>{writes=Math.max(writes,args[3].length);return target.write!(...args);};
const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  const result = await runSofficeFileCli(["--convert-to", "csv", "/source.ods"], { filesystem:filesystem,
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(decode(bytes)); } } });
  assert.equal(result.exitCode, 0);
  assert.equal(decode(await readFuseFile(fs, "/source.csv")), text + "\n");
  assert.ok(opened > 0); assert.equal(closed, opened);
  assert.ok(reads > 0 && reads <= 16384); assert.ok(writes > 0 && writes <= 16384);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.csv", "source.ods"]);
});

for (const format of ['csv', 'xlsx'] as const) it(`does not retain all scalar ODS cells while exporting ${format}`, async () => {
  const source = createStoredZipArchive({'content.xml': encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Data">
    <table:table-row table:number-rows-repeated="200"><table:table-cell office:value-type="string"><text:p>record</text:p></table:table-cell></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const filesystem = createMemoryFuseFileSystem(); await writeFuseFile(filesystem, '/records.ods', source);
  const push = Array.prototype.push;
  Array.prototype.push = function (...items) {
    if (this.length >= 64 && items.some(item => item && typeof item === 'object' && 'row' in item && 'column' in item && 'value' in item))
      throw new Error('whole worksheet cell array forbidden');
    return push.apply(this, items);
  };
  try {
    const result = await runSofficeFileCli(['--convert-to', format, '/records.ods'], {filesystem:filesystem,
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
  } finally {Array.prototype.push = push;}
  const bytes = await readFuseFile(filesystem, `/records.${format}`);
  if (format === 'csv') assert.equal(decode(bytes), 'record\n'.repeat(200));
  else {
    const engine = createEngine({formats: [xlsxFormat]});
    try {
      const book = await engine.readWorkbook({kind: 'stream', filename: 'records.xlsx', source: [bytes]}, {}, {signal: new AbortController().signal});
      assert.equal(book.sheets[0]!.cells.length, 200);
      assert.deepEqual({...book.sheets[0]!.cells.at(-1)?.value}, {kind: 'string', value: 'record'});
    } finally {await engine.dispose();}
  }
});

for (const format of ['csv', 'xlsx'] as const) it(`recalculates ODS cached arithmetic when exporting to ${format}`, async () => {
  const source = createStoredZipArchive({'content.xml': encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"><office:body><office:spreadsheet><table:table table:name="Data">
    <table:table-row><table:table-cell table:formula="of:=1+1" office:value-type="float" office:value="7"/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const filesystem = createMemoryFuseFileSystem(); await writeFuseFile(filesystem, '/cached.ods', source);
  const result = await runSofficeFileCli(['--convert-to', format, '/cached.ods'], {filesystem:filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  const bytes = await readFuseFile(filesystem, `/cached.${format}`);
  if (format === 'csv') assert.equal(decode(bytes), '2\n');
  else {
    const engine = createEngine({formats: [xlsxFormat]});
    try {
      const book = await engine.readWorkbook({kind: 'stream', filename: 'cached.xlsx', source: [bytes]}, {}, {signal: new AbortController().signal});
      const cell = book.sheets[0]!.cells[0]!;
      assert.equal(cell.formula, '=1+1'); assert.deepEqual({...cell.value}, {kind: 'number', value: 2});
    } finally {await engine.dispose();}
  }
});
