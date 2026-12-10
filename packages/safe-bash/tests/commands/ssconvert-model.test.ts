import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createFixture, snapshotFiles } from "./ssconvert/filesystem.js";
import { Shell } from "../../src/shell/index.js";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";
import { createEngine, createResourceIO } from "safe-bash-command-ssconvert";


const binding = { codecs: [], limits: { inputBytes: 100000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 1000 }, environment: { env: {}, locale: "C", timezone: "UTC" } };
const mps = 'NAME          ORIGINAL\nROWS\n N COST\n L CAP\nCOLUMNS\n X COST 2 CAP 3\n Y COST -1 CAP 1\nRHS\n RHS CAP 9\nBOUNDS\n UP B X 4\nENDATA\n';

test("ssconvert merges through the shared SDK with exact diagnostics and replay effects", async () => {
  const volume = await createFixture({ "/one.csv": "1", "/two.csv": "2", "/keep": "untouched" });
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(binding));
  try {
    const args = "--set=invalid -I Gnumeric_stf:stf_csvtab -T Gnumeric_XmlIO:sax:0 /one.csv /two.csv";
    const merged = await shell.exec(`ssconvert -M /merged.xml ${args}`);
    assert.equal(merged.exitCode, 0, merged.stderr);
    assert.equal(merged.stdout, "");
    assert.equal(merged.stderr, "Adding sheets from file:///one.csv\nAdding sheets from file:///two.csv\n");
    const bytes = new TextDecoder().decode(await readFuseFile(volume, "/merged.xml"));
    const replay = await shell.exec(`ssconvert -M fd://1 ${args}`);
    assert.equal(replay.exitCode, 0, replay.stderr);
    assert.equal(replay.stderr, merged.stderr);
    assert.equal(replay.stdout, bytes);
    const restored = await shell.exec("ssconvert -T Gnumeric_stf:stf_csv /merged.xml fd://1");
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, "1\n");
    const collision = await shell.exec("ssconvert -M /collision.xml -T Gnumeric_XmlIO:sax:0 /one.csv /one.csv");
    assert.equal(collision.exitCode, 0, collision.stderr);
    assert.equal(collision.stderr, "Adding sheets from file:///one.csv\nAdding sheets from file:///one.csv\n");
    const collisionBytes = new TextDecoder().decode(await readFuseFile(volume, "/collision.xml"));
    assert.ok(collisionBytes.includes("<gnm:Name>one.csv(2)</gnm:Name>"));
    const graphs = await shell.exec("ssconvert --export-graphs -T png -M /graph.png /one.csv /two.csv");
    assert.equal(graphs.exitCode, 0, graphs.stderr);
    assert.equal(graphs.stdout, "");
    assert.equal(graphs.stderr, merged.stderr);
    const rejected = await shell.exec("ssconvert -M /merged.xml -T Gnumeric_stf:stf_csv -O sheet=one /one.csv /two.csv");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr, 'ssconvert: Unknown sheet "one"\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, "/merged.xml")), bytes);
    assert.deepEqual(await snapshotFiles(volume), { "/one.csv": "1", "/two.csv": "2", "/keep": "untouched", "/merged.xml": bytes, "/collision.xml": collisionBytes });
  } finally { await shell.dispose(); }
});
const glpk = '\\ Created by Gnumeric 1.12.61\n\nMinimize\n obj: 2 X_1 - X_2\n\nSubject to\n C_0: 3 X_1 + X_2 <= 9\n C_1: X_1 <= 4\n\nBounds\n X_1 >= 0\n X_2 >= 0\n\nEnd\n';
const lp = '/* Created by Gnumeric 1.12.61 */\n\n/* Object function */\nmin: 2 B10 - B11;\n\n/* Constraints */\nB10 >= 0;\nB11 >= 0;\nCONSTR_0: 3 B10 + B11 <= 9;\nCONSTR_0: B10 <= 4;\n\n/* Declarations */\n\n/* The End */\n';

for (const [format, expected] of [['Gnumeric_glpk:glpk', glpk], ['Gnumeric_lpsolve:lpsolve', lp]]) test(`ssconvert ${format} uses SDK engine and preserves replay namespace`, async () => {
  const volume = await createFixture({ '/original.mps': mps, '/keep': 'untouched' });
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(binding));
  const engine = createEngine(binding);
  try {
    const command = await shell.exec(`ssconvert -I Gnumeric_mps:mps -T ${format} /original.mps /result`);
    assert.equal(command.exitCode, 0, command.stderr); assert.equal(command.stderr, ''); assert.equal(command.stdout, '');
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, '/result')), expected);
    const replay = await shell.exec(`ssconvert -I Gnumeric_mps:mps -T ${format} /original.mps fd://1`);
    assert.equal(replay.exitCode, 0, replay.stderr); assert.equal(replay.stderr, ''); assert.equal(replay.stdout, expected);
    const checkpoint = await shell.exec('ssconvert -I Gnumeric_mps:mps -T Gnumeric_XmlIO:sax:0 /original.mps /checkpoint.xml');
    assert.equal(checkpoint.exitCode, 0, checkpoint.stderr); assert.equal(checkpoint.stderr, '');
    const restored = await shell.exec(`ssconvert -T ${format} /checkpoint.xml fd://1`);
    assert.equal(restored.exitCode, 0, restored.stderr); assert.equal(restored.stderr, ''); assert.equal(restored.stdout, expected);
    const chunks: Uint8Array[] = [];
    const sdk = await engine.convert({ input: { kind: 'stream', source: [new TextEncoder().encode(mps)] }, importType: 'Gnumeric_mps:mps', exportType: format!,
      destination: { kind: 'stream', sink: { async write(bytes) { chunks.push(new Uint8Array(bytes)); } } } }, { signal: new AbortController().signal });
    assert.equal(sdk.exitCode, 0); assert.deepEqual(sdk.diagnostics, []); assert.deepEqual(chunks, [new TextEncoder().encode(expected)]);
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, '/original.mps')), mps); assert.equal(new TextDecoder().decode(await readFuseFile(volume, '/keep')), 'untouched');
    assert.deepEqual(Object.keys(await snapshotFiles(volume)).sort(), ['/checkpoint.xml', '/keep', '/original.mps', '/result']);
  } finally { await engine.dispose(); await shell.dispose(); }
});

test('ssconvert graph image command and SDK preserve target IDs, reversed ties and failure namespaces', async () => {
  const graph = (name: string) => `<g:SheetObjectGraph Name="${name}" AnchorMode="2" ObjectBound="A1:A1" ObjectOffset="0 0 71 35"><GogObject type="GogGraph"/></g:SheetObjectGraph>`;
  const original = `<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>One</g:Name><g:Objects>${graph('First')}${graph('Last')}</g:Objects><g:Cells/></g:Sheet><g:Sheet><g:Name>Two</g:Name><g:Objects>${graph('Later')}</g:Objects><g:Cells/></g:Sheet></g:Sheets></g:Workbook>`;
  const volume = await createFixture({ '/original.gnumeric': original });
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(binding));
  const bad = await shell.exec('ssconvert --export-graphs -T bad /original.gnumeric /bad-%n-%o.bin');
  assert.equal(bad.exitCode, 1);
  assert.equal(bad.stdout, '');
  assert.equal(bad.stderr, '[GOImage::get_format_from_name] Unknown format name (bad)\nFailed to write file:///bad-0-Last.bin: Unknown image format\n[GOImage::get_format_from_name] Unknown format name (bad)\nFailed to write file:///bad-1-First.bin: Unknown image format\n');
  assert.equal(Buffer.from(await readFuseFile(volume, '/bad-0-Last.bin')).length, 0);
  assert.equal(Buffer.from(await readFuseFile(volume, '/bad-1-First.bin')).length, 0);
  await assert.rejects(statFusePath(volume, '/bad-2-Later.bin'), { code: "ENOENT" });
  const good = await shell.exec('ssconvert --export-graphs -T svg /original.gnumeric /graph-%n-%o.svg');
  assert.equal(good.exitCode, 0, good.stderr);
  assert.equal(good.stdout, ''); assert.equal(good.stderr, '');
  assert.match(new TextDecoder().decode(await readFuseFile(volume, '/graph-2-Later.svg')).toString(), /width="71" height="35"/u);
  await mkdirFusePath(volume, '/denied-0.svg');
  const denied = await shell.exec('ssconvert --export-graphs -T svg /original.gnumeric /denied-%n.svg');
  assert.equal(denied.exitCode, 1);
  assert.equal(denied.stderr, 'Failed to write file:///denied-0.svg: /denied-0.svg: Is not a regular file\n');
  assert.equal((await statFusePath(volume, '/denied-0.svg')).type, "directory");
  assert.equal((await statFusePath(volume, '/denied-1.svg')).type, "file");
  await assert.rejects(statFusePath(volume, '/denied-2.svg'), { code: "ENOENT" });
  const engine = createEngine({ ...binding, filesystem: createResourceIO({ cwd: '/', filesystem: {
    async read(path) { return [await readFuseFile(volume, path)]; },
    async write(path, bytes) { await writeFuseFile(volume, path, Buffer.from(bytes)); }
  } }) });
  try {
    const sdkFiles: string[] = [];
    const result = await engine.exportGraphs({ input: { kind: 'stream', source: [new TextEncoder().encode(original)], filename: '/original.gnumeric' }, graph: { template: '/sdk-%n-%o.svg', format: 'svg' } }, { signal: new AbortController().signal });
    for (const artifact of result.artifacts) {
      assert.ok(artifact.uri);
      sdkFiles.push(artifact.uri);
    }
    assert.equal(result.exitCode, 0);
    assert.deepEqual(sdkFiles, ['file:///sdk-0-Last.svg', 'file:///sdk-1-First.svg', 'file:///sdk-2-Later.svg']);
    assert.equal(new TextDecoder().decode(await readFuseFile(volume, '/sdk-0-Last.svg')), new TextDecoder().decode(await readFuseFile(volume, '/graph-0-Last.svg')));
  } finally { await engine.dispose(); }
});

test('ssconvert opaque background pixels use the same command and SDK renderer through replay', async () => {
  const original = '<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Background</g:Name><g:Objects><g:SheetObjectGraph Name="Solid" AnchorMode="2" ObjectBound="A1:A1" ObjectOffset="0 0 72 36"><GogObject type="GogGraph"><property name="style" type="GogStyle"><line dash="none" auto-dash="0"/><fill type="pattern" auto-type="0" is-auto="0"><pattern type="solid" back="12:34:56:FF" fore="0:0:0:FF" auto-pattern="0"/></fill></property></GogObject></g:SheetObjectGraph></g:Objects><g:Cells/></g:Sheet></g:Sheets></g:Workbook>';
  const volume = await createFixture({ '/background.gnumeric': original });
  const shell = new Shell({ fs: volume }).use(ssconvertCommands(binding));
  for (let replay = 0; replay < 2; replay++) {
    const command = await shell.exec('ssconvert --export-graphs -T png /background.gnumeric /command-%n.png');
    assert.equal(command.exitCode, 0, command.stderr);
    assert.equal(command.stdout, ''); assert.equal(command.stderr, '');
  }
  const engine = createEngine({ ...binding, filesystem: createResourceIO({ cwd: '/', filesystem: {
    async read(path) { return [await readFuseFile(volume, path)]; },
    async write(path, bytes) { await writeFuseFile(volume, path, Buffer.from(bytes)); }
  } }) });
  try {
    const result = await engine.exportGraphs({ input: { kind: 'stream', source: [new TextEncoder().encode(original)], filename: '/background.gnumeric' }, graph: { template: '/sdk-%n.png', format: 'png' } }, { signal: new AbortController().signal });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.artifacts.map(artifact => artifact.uri), ['file:///sdk-0.png']);
    assert.deepEqual(Buffer.from(await readFuseFile(volume, '/sdk-0.png')), Buffer.from(await readFuseFile(volume, '/command-0.png')));
    assert.deepEqual(Object.keys(await snapshotFiles(volume)).sort(), ['/background.gnumeric', '/command-0.png', '/sdk-0.png']);
  } finally { await engine.dispose(); }
});
