import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createFixture, snapshotFiles, trackReads } from "./ssconvert/filesystem.js";
import { createZipCodec } from "@poe-code/office-package";
import { createEngine, runCommand } from "safe-bash-command-ssconvert";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";

const config = { codecs: [], environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 8, operations: 1000 } };
const csvLabelLoss = "Label ranges and automatic label lookup are omitted by Gnumeric_stf:stf_csv\n";
const xmlLabelLoss = "Label ranges and automatic label lookup are omitted by Gnumeric_XmlIO:sax:0\n";

test("ODF savers use the command/SDK engine with distinct profiles and replay bytes", async () => {
  const volume = await createFixture({ "/original.gnumeric": '<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>S</g:Name><g:Cells><g:Cell Row="0" Col="0" ValueType="50">#DIV/0!</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>', "/keep": "untouched" });
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(config));
  const engine = createEngine({ ...config, filesystem: {
    async read(uri, signal) { signal.throwIfAborted(); return [await readFuseFile(volume, uri)]; },
    async write(uri, bytes, signal) { signal.throwIfAborted(); await writeFuseFile(volume, uri, Buffer.from(bytes)); }
  } });
  try {
    for (const profile of ["openoffice", "odf"]) {
      const result = await shell.exec(`ssconvert -T Gnumeric_OpenCalc:${profile} /original.gnumeric /${profile}.ods`);
      assert.equal(result.exitCode, 0); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
      const sdk = await runCommand(["-T", `Gnumeric_OpenCalc:${profile}`, "/original.gnumeric", `/sdk-${profile}.ods`], engine,
        { signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(sdk.exitCode, result.exitCode);
      assert.deepEqual(Buffer.from(await readFuseFile(volume, `/${profile}.ods`)), Buffer.from(await readFuseFile(volume, `/sdk-${profile}.ods`)));
      const replay = await shell.exec(`ssconvert -T Gnumeric_stf:stf_csv /${profile}.ods fd://1`);
      assert.equal(replay.exitCode, 0); assert.equal(replay.stdout, "#DIV/0!\n");
    }
    const automatic = await shell.exec("ssconvert /original.gnumeric /auto.ods");
    assert.equal(automatic.exitCode, 0); assert.deepEqual(Buffer.from(await readFuseFile(volume, "/auto.ods")), Buffer.from(await readFuseFile(volume, "/odf.ods")));
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/keep")), "untouched");
    assert.deepEqual(Object.keys(await snapshotFiles(volume)).sort(), ["/auto.ods", "/keep", "/odf.ods", "/openoffice.ods", "/original.gnumeric", "/sdk-odf.ods", "/sdk-openoffice.ods"]);
  } finally { await engine.dispose(); }
});
async function fixture(body: string, mime = "application/vnd.oasis.opendocument.spreadsheet", styles = "", automaticLabelLookup: boolean | null = false) {
  const zip = createZipCodec(), signal = new AbortController().signal;
  const bounds = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
    maxMembers: 20, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
  const urn = "urn:oasis:names:tc:opendocument:xmlns:";
  const calc = body.includes("calculation-settings") || automaticLabelLookup === null ? "" : `<t:calculation-settings t:automatic-find-labels="${automaticLabelLookup}"/>`;
  const content = `<o:document-content xmlns:o="${urn}office:1.0" xmlns:t="${urn}table:1.0" xmlns:x="${urn}text:1.0" xmlns:s="${urn}style:1.0" xmlns:n="${urn}datastyle:1.0"><o:automatic-styles>${styles}</o:automatic-styles><o:body><o:spreadsheet>${calc}${body}</o:spreadsheet></o:body></o:document-content>`;
  const entries = [];
  for (const [name, source] of Object.entries({ mimetype: mime, "content.xml": content })) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(source),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, bounds, signal));
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, bounds, signal);
}

for (const lookup of [null, false, true]) test(`ssconvert OpenCalc preserves SDK diagnostics, native input and replay with label lookup ${lookup ?? "default"}`, async () => {
  const source = await fixture('<t:table t:name="S"><t:table-row><t:table-cell o:value-type="string"><x:p>hello</x:p></t:table-cell><t:table-cell t:formula="of:=1+2" o:value-type="float" o:value="99"/></t:table-row></t:table>', undefined, "", lookup);
  const volume = await createFixture({ "/keep": "untouched" }); await writeFuseFile(volume, "/book.ots", Buffer.from(source));
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(config)), engine = createEngine(config);
  try {
    const command = await shell.exec("ssconvert -T Gnumeric_XmlIO:sax:0 /book.ots /round.xml");
    assert.equal(command.exitCode, 0, command.stderr); assert.equal(command.stderr, lookup === false ? "" : xmlLabelLoss); assert.equal(command.stdout, "");
    const chunks: Uint8Array[] = [];
    const sdk = await engine.convert({ input: { kind: "stream", filename: "book.ots", source: [source] }, exportType: "Gnumeric_XmlIO:sax:0",
      destination: { kind: "stream", sink: { async write(bytes) { chunks.push(new Uint8Array(bytes)); } } } }, { signal: new AbortController().signal });
    assert.equal(sdk.exitCode, 0); assert.deepEqual(sdk.diagnostics.map(d => d.code), lookup === false ? [] : ["label-range-loss-warning"]);
    assert.equal(sdk.diagnostics.map(d => d.bytes ? new TextDecoder().decode(d.bytes) : d.message + "\n").join(""), command.stderr);
    assert.deepEqual(await readFuseFile(volume, "/round.xml"), chunks[0]);
    const cached = await shell.exec("ssconvert -T Gnumeric_stf:stf_csv /book.ots fd://1");
    assert.equal(cached.exitCode, 0, cached.stderr); assert.equal(cached.stderr, lookup === false ? "" : csvLabelLoss); assert.equal(cached.stdout, "hello,3\n");
    const replay = await shell.exec("ssconvert --recalc -T Gnumeric_stf:stf_csv /round.xml fd://1");
    assert.equal(replay.exitCode, 0, replay.stderr); assert.equal(replay.stderr, ""); assert.equal(replay.stdout, "hello,3\n");
    assert.deepEqual(await readFuseFile(volume, "/book.ots"), source);
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/keep")), "untouched");
    assert.deepEqual(Object.keys(await snapshotFiles(volume)).sort(), ["/book.ots", "/keep", "/round.xml"]);
  } finally { await engine.dispose(); await shell.dispose(); }
});

test("OpenCalc style families survive SDK import, command checkpoint and replay", async () => {
  const styles = '<n:number-style s:name="Fixed"><n:number n:decimal-places="2"/></n:number-style>' +
    '<s:style s:name="Shared" s:family="table-cell" s:data-style-name="Fixed"/>' +
    '<s:style s:name="Shared" s:family="table"><s:table-properties t:display="false"/></s:style>' +
    '<s:style s:name="Shared" s:family="table-row"><s:table-row-properties s:row-height="18pt"/></s:style>' +
    '<s:style s:name="Shared" s:family="table-column"><s:table-column-properties s:column-width="36pt"/></s:style>';
  const source = await fixture('<t:table t:name="S" t:style-name="Shared"><t:table-column t:style-name="Shared"/><t:table-row t:style-name="Shared"><t:table-cell t:style-name="Shared" o:value="1.25"/><t:table-cell o:boolean-value="FALSE"/></t:table-row></t:table>', undefined, styles, true);
  const volume = await createFixture({ "/keep": "unchanged" }); await writeFuseFile(volume, "/book.ods", Buffer.from(source));
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(config)), engine = createEngine(config);
  const signal = new AbortController().signal;
  try {
    const imported = await engine.readWorkbook({ kind: "stream", filename: "book.ods", source: [source] }, {}, { signal });
    assert.equal(imported.automaticLabelLookup, true);
    const original = imported.sheets[0]!;
    assert.equal(original.visibility, "hidden"); assert.equal(original.rows?.[0]?.sizePoints, 18);
    assert.equal(original.columns?.[0]?.sizePoints, 36); assert.equal(original.cells[0]?.format, "0.00");
    const saved = await shell.exec("ssconvert -T Gnumeric_XmlIO:sax:0 /book.ods /checkpoint.xml");
    assert.equal(saved.exitCode, 0, saved.stderr); assert.equal(saved.stderr, xmlLabelLoss);
    const checkpoint = await readFuseFile(volume, "/checkpoint.xml");
    const loaded = await engine.readWorkbook({ kind: "stream", filename: "checkpoint.xml", source: [checkpoint] }, {}, { signal });
    const replayed = loaded.sheets[0]!;
    assert.equal(replayed.visibility, "hidden"); assert.equal(replayed.rows?.[0]?.sizePoints, 18);
    assert.equal(replayed.columns?.[0]?.sizePoints, 36); assert.equal(replayed.cells[0]?.format, "0.00");
    for (const input of ["/book.ods", "/checkpoint.xml"]) {
      const result = await shell.exec(`ssconvert -T Gnumeric_stf:stf_csv -O sheet=S ${input} fd://1`);
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, input === "/book.ods" ? csvLabelLoss : ""); assert.equal(result.stdout, "1.25,FALSE\n");
    }
    assert.deepEqual(await readFuseFile(volume, "/book.ods"), source);
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/keep")), "unchanged");
  } finally { await engine.dispose(); await shell.dispose(); }
});

test("OpenCalc repeat budget failure preserves destination and cleans invocation outputs", async () => {
  const source = await fixture('<t:table t:name="S"><t:table-row t:number-rows-repeated="100"><t:table-cell t:number-columns-repeated="100" o:value="1"/></t:table-row></t:table>');
  const volume = await createFixture({ "/result.csv": "keep", "/keep": "untouched" }); await writeFuseFile(volume, "/book.ods", Buffer.from(source));
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(config));
  try {
    const result = await shell.exec("ssconvert -T Gnumeric_stf:stf_csv /book.ods /result.csv");
    assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
    assert.equal(result.stderr, "ssconvert OpenDocument cells limit exceeded\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/result.csv")), "keep");
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/keep")), "untouched");
    assert.deepEqual(Object.keys(await snapshotFiles(volume)).sort(), ["/book.ods", "/keep", "/result.csv"]);
  } finally { await shell.dispose(); }
});

test("OpenCalc passive drawing links confer no virtual filesystem or network authority", async () => {
  const source = await fixture('<t:table t:name="S"><t:table-row><t:table-cell o:value-type="string"><x:p>safe</x:p><d:frame xmlns:d="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:xl="http://www.w3.org/1999/xlink"><d:image xl:href="file:///secret"/><d:image xl:href="https://invalid.example/image.png"/></d:frame></t:table-cell></t:table-row></t:table>');
  const volume = await createFixture({ "/secret": "must not be read" }); await writeFuseFile(volume, "/book.ods", Buffer.from(source));
  const base = volume, reads: string[] = [];
  trackReads(base, reads);
  const shell = new Shell({ fs: base }).use(ssconvertCommands(config));
  try {
    const result = await shell.exec("ssconvert -T Gnumeric_stf:stf_csv /book.ods fd://1");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, ""); assert.equal(result.stdout, "safe\n");
    assert.deepEqual(reads, ["/book.ods"]);
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/secret")), "must not be read");
    assert.deepEqual(Object.keys(await snapshotFiles(volume)).sort(), ["/book.ods", "/secret"]);
  } finally { await shell.dispose(); }
});
test("OpenCalc warnings precede output and malformed forced input has command/SDK status parity", async () => {
  const source = await fixture('<t:table t:name="S"><t:unknown/><t:table-row><t:table-cell o:value="2"/></t:table-row></t:table>');
  const volume = createMemoryFuseFileSystem(); await writeFuseFile(volume, "/book.ods", Buffer.from(source));
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(config)), engine = createEngine(config);
  try {
    const command = await shell.exec("ssconvert -T Gnumeric_stf:stf_csv /book.ods fd://1");
    const output: Uint8Array[] = [];
    const sdk = await engine.convert({ input: { kind: "stream", filename: "book.ods", source: [source] }, exportType: "Gnumeric_stf:stf_csv",
      destination: { kind: "stream", sink: { async write(bytes) { output.push(new Uint8Array(bytes)); } } } }, { signal: new AbortController().signal });
    assert.equal(command.exitCode, sdk.exitCode); assert.equal(command.exitCode, 0);
    assert.equal(command.stdout, new TextDecoder().decode(output[0])); assert.equal(command.stdout, "2\n");
    assert.equal(command.stderr, sdk.diagnostics.map(d => d.bytes ? new TextDecoder().decode(d.bytes) : d.message + "\n").join(""));
    assert.equal(command.stderr, "Unexpected element 't:unknown' in state : \n\tdocument-content -> body -> spreadsheet -> table\n".repeat(2));
    await writeFuseFile(volume, "/bad.ods", Buffer.from(new Uint8Array([1, 2, 3])));
    const bad = await shell.exec("ssconvert -I Gnumeric_OpenCalc:openoffice -T Gnumeric_stf:stf_csv /bad.ods fd://1");
    const malformed = createEngine({ ...config, filesystem: { async read(uri) {
      return [await readFuseFile(volume, uri)];
    }, async write() { assert.fail("no output on failure"); } } });
    try {
      const stderr: Uint8Array[] = [];
      const failed = await runCommand(["-I", "Gnumeric_OpenCalc:openoffice", "-T", "Gnumeric_stf:stf_csv", "/bad.ods", "fd://1"], malformed,
        { signal: new AbortController().signal, stdout: { async write() { assert.fail("no output on failure"); } },
          stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } } });
      assert.equal(bad.exitCode, failed.exitCode); assert.equal(bad.exitCode, 1); assert.equal(bad.stdout, "");
      assert.equal(bad.stderr, stderr.map(b => new TextDecoder().decode(b)).join(""));
    } finally { await malformed.dispose(); }
  } finally { await engine.dispose(); await shell.dispose(); }
});
