import { readFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createFixture, snapshotFiles } from "./ssconvert/filesystem.js";
import { Shell } from "../../src/shell/index.js";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";
import { createEngine } from "safe-bash-command-ssconvert";
import golden from "../../../safe-bash-command-ssconvert/src/codecs/latex-roff-golden.json" with { type: "json" };


const binding = { codecs: [], limits: { inputBytes: 100000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 1000 }, environment: { env: {}, locale: "C", timezone: "UTC" } };
for (const [format, capture] of Object.entries(golden.small.exports)) test(`ssconvert ${format} keeps CLI/SDK/native bytes and replay namespace effects`, async () => {
  const volume = await createFixture({ "/input.gnumeric": golden.small.source, "/keep": "untouched" });
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(binding));
  const engine = createEngine(binding);
  try {
    const command = await shell.exec(`ssconvert -T Gnumeric_html:${format} /input.gnumeric /result`);
    assert.equal(command.exitCode, capture.status, command.stderr); assert.equal(command.stdout, ""); assert.equal(command.stderr, capture.stderr);
    const expected = new Uint8Array(Buffer.from(capture.base64, "base64"));
    assert.deepEqual(await readFuseFile(volume, "/result"), expected);
    const replay = await shell.exec(`ssconvert -T Gnumeric_html:${format} /input.gnumeric fd://1`);
    assert.equal(replay.exitCode, command.exitCode); assert.equal(replay.stderr, command.stderr); assert.deepEqual(replay.stdoutBytes, expected);
    const chunks: Uint8Array[] = [];
    const sdk = await engine.convert({ input: { kind: "stream", source: [new TextEncoder().encode(golden.small.source)] }, exportType: `Gnumeric_html:${format}`, destination: { kind: "stream", sink: { async write(bytes) { chunks.push(new Uint8Array(bytes)); } } } }, { signal: new AbortController().signal });
    assert.equal(sdk.exitCode, command.exitCode); assert.deepEqual(sdk.diagnostics, []); assert.deepEqual(chunks, [expected]);
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/input.gnumeric")), golden.small.source); assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/keep")), "untouched");
    assert.deepEqual(Object.keys(await snapshotFiles(volume)).sort(), ["/input.gnumeric", "/keep", "/result"]);
  } finally { await engine.dispose(); await shell.dispose(); }
});
test("ssconvert glossary derives language from VFS output filename with injected time", async () => {
  const source = '<Workbook xmlns="http://www.gnumeric.org/v10.dtd"><Sheets><Sheet><Name>Glossary</Name><Cells><Cell Row="0" Col="0" ValueType="60">Term</Cell><Cell Row="0" Col="2" ValueType="60">FR</Cell><Cell Row="1" Col="0" ValueType="60">café</Cell><Cell Row="1" Col="1" ValueType="60">drink</Cell><Cell Row="1" Col="2" ValueType="60">thé</Cell></Cells></Sheet></Sheets></Workbook>';
  const volume = await createFixture({ "/input.gnumeric": source });
  const clock = { now: () => Date.UTC(2026, 8, 20, 12, 34) };
  const shell = new Shell({ fs: volume }).use(ssconvertCommands({ ...binding, clock }));
  const chunks: Uint8Array[] = [];
  const engine = createEngine({ ...binding, clock, filesystem: { async read() { return [new TextEncoder().encode(source)]; }, async write(_uri, bytes) { chunks.push(new Uint8Array(bytes)); } } });
  try {
    const result = await shell.exec("ssconvert -T Gnumeric_GnomeGlossary:po /input.gnumeric /fr.po");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, ""); assert.equal(result.stdout, "");
    await engine.convert({ input: { kind: "stream", source: [new TextEncoder().encode(source)] }, destination: { kind: "resource", uri: "/fr.po" }, exportType: "Gnumeric_GnomeGlossary:po" }, { signal: new AbortController().signal });
    assert.deepEqual(await readFuseFile(volume, "/fr.po"), chunks[0]);
    assert.ok(new TextDecoder().decode(await readFuseFile(volume, "/fr.po")).includes('msgid "café"\nmsgstr "thé"\n'));
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/input.gnumeric")), source);
  } finally { await shell.dispose(); await engine.dispose(); }
});
