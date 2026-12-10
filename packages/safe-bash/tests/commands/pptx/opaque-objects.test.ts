import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { trackFileOpens } from "./filesystem.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createPptxCommandEngine, createPresentation } from "safe-bash-pptx-engine";
import { opaqueContext, opaqueDeck } from "../../../../safe-bash-presentation-engine/tests/fixtures/opaque-deck.js";
import { storedArchive } from "../../../../safe-bash-presentation-engine/tests/fixtures/archive.js";
import { inspectZip } from "../../../../safe-bash-presentation-engine/tests/zip-reader.js";
import { parseXmlPart } from "../../../../safe-bash-presentation-engine/src/xml.js";
import { pptxCommands } from "../../../src/commands/pptx/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";

async function setup() {
  const fixture = opaqueDeck();
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({ "/work/deck.pptx": Buffer.from(fixture.bytes) })) {
    if (content === null) await mkdirFusePath(volume, path, { recursive: true });
    else await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  const fs = { ...volume };
  const shell = new Shell({ fs, cwd: "/work" }).use(pptxCommands({ engine: createPptxCommandEngine({ context: opaqueContext, maxOutputBytes: 131072, maxArgumentBytes: 8192 }) }));
  return { shell, volume, fixture };
}

test("pptx lists opaque active content without interpreting payload bytes", async () => {
  const { shell, volume, fixture } = await setup();
  const result = await shell.exec("pptx objects list deck.pptx --scope shared --json");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout);
  assert.equal(output.operation, "objects.list");
  assert.equal(output.affected, 0);
  assert.deepEqual(output.errors, []);
  assert.equal(output.data.activationPerformed, false);
  assert.equal(output.data.recursiveParsingPerformed, false);
  const object = output.data.objects.find((item: { part: string }) => item.part === "/ppt/embeddings/capsule.bin");
  assert.equal(object.activeContent, true);
  assert.equal(object.bytes, 11);
  assert.deepEqual(object.dependencies, ["/ppt/media/preview.bin"]);
  assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), fixture.bytes);
});

test("pptx identifies parameterized active media types through an unknown relationship", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Network access forbidden"); });
  const contentType = "APPLICATION/VND.MS-OFFICE.VBAPROJECT;version=1";
  const encode = (value: string) => new TextEncoder().encode(value);
  const bytes = storedArchive([
    { name: "[Content_Types].xml", bytes: encode(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/embeddings/note.dat" ContentType="${contentType}"/></Types>`) },
    { name: "_rels/.rels", bytes: encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="deck" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>') },
    { name: "ppt/presentation.xml", bytes: encode('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>') },
    { name: "ppt/_rels/presentation.xml.rels", bytes: encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="note" Type="urn:opaque-note" Target="embeddings/note.dat"/></Relationships>') },
    { name: "ppt/embeddings/note.dat", bytes: new Uint8Array([5, 9, 17]) }
  ]);
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({ "/work/deck.pptx": Buffer.from(bytes) })) {
    if (content === null) await mkdirFusePath(volume, path, { recursive: true });
    else await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  const reads: string[] = [];
  const fs = trackFileOpens(volume, reads);
  const shell = new Shell({ fs, cwd: "/work" }).use(pptxCommands({ engine: createPptxCommandEngine({ context: opaqueContext, maxOutputBytes: 131072, maxArgumentBytes: 8192 }) }));
  const result = await shell.exec("pptx objects list deck.pptx --json");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout);
  assert.equal(output.operation, "objects.list");
  assert.equal(output.affected, 0);
  assert.deepEqual(output.errors, []);
  assert.equal(output.data.activationPerformed, false);
  assert.equal(output.data.recursiveParsingPerformed, false);
  assert.equal(output.data.objects.length, 1);
  const object = output.data.objects[0];
  assert.equal(object.part, "/ppt/embeddings/note.dat");
  assert.equal(object.kind, "active-payload");
  assert.equal(object.contentType, contentType);
  assert.equal(object.bytes, 3);
  assert.equal(object.activeContent, true);
  assert.deepEqual(object.activeReasons, ["potentially-active-active-payload"]);
  assert.deepEqual(object.owners, ["/ppt/presentation.xml"]);
  assert.deepEqual(object.dependencies, []);
  assert.deepEqual(object.missing, []);
  assert.deepEqual(object.externalRelationships, []);
  assert.deepEqual(reads, ["/work/deck.pptx"]);
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), bytes);
});

test("pptx validates closure extraction without output and exposes font inventory", async () => {
  const { shell } = await setup();
  const result = await shell.exec("pptx objects extract deck.pptx --part /ppt/embeddings/capsule.bin --dry-run --json");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.data.dryRun, true);
  assert.deepEqual(output.data.outputs.map((item: { part: string }) => item.part).sort(), ["/ppt/embeddings/_rels/capsule.bin.rels", "/ppt/embeddings/capsule.bin", "/ppt/media/preview.bin"]);
  for (const item of output.data.outputs) {
    assert.equal(item.name.split("/").length, 1);
    assert.equal(item.name.includes(".."), false);
    assert.equal(item.name.includes("\\"), false);
  }
  const fonts = await shell.exec("pptx fonts list deck.pptx --json");
  assert.equal(fonts.exitCode, 0, fonts.stdout + fonts.stderr);
  assert.deepEqual(JSON.parse(fonts.stdout).data.fonts.map((item: { part: string }) => item.part), ["/ppt/fonts/family.fntdata"]);
});

test("pptx rejects unsupported object selectors and undeclared extraction publication", async () => {
  const { shell } = await setup();
  const selector = await shell.exec("pptx objects list deck.pptx --slide 1 --json");
  assert.equal(selector.exitCode, 2);
  const result = await shell.exec("pptx objects extract deck.pptx --part /ppt/embeddings/capsule.bin --output-dir /out --json");
  assert.equal(result.exitCode, 3);
  assert.equal(JSON.parse(result.stdout).errors[0].code, "publication-unsupported");
});

test("pptx refuses slide import with an unsupported object reference before publication", async () => {
  const { shell, volume } = await setup();
  const target = await createPresentation({ slides: [{ name: "Landing" }] }, opaqueContext);
  const members = new Map<string, Uint8Array>(inspectZip(target).map(item => [item.name, item.payload]));
  const name = "ppt/slides/_rels/slide1.xml.rels";
  const xml = parseXmlPart(members.get(name)!, opaqueContext.xmlLimits);
  members.set(name, xml.spliceChildren(xml.root, xml.root.children.length, 0, [
    '<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="attachment" Type="urn:unsupported-object-reference" Target="../embeddings/capsule.bin"/>'
  ]).bytes());
  members.set("ppt/embeddings/capsule.bin", new Uint8Array([0, 255, 19]));
  const types = parseXmlPart(members.get("[Content_Types].xml")!, opaqueContext.xmlLimits);
  members.set("[Content_Types].xml", types.spliceChildren(types.root, types.root.children.length, 0, [
    '<Override xmlns="http://schemas.openxmlformats.org/package/2006/content-types" PartName="/ppt/embeddings/capsule.bin" ContentType="application/octet-stream"/>'
  ]).bytes());
  const source = storedArchive([...members].map(([name, bytes]) => ({ name, bytes })));
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(target));
  await writeFuseFile(volume, "/work/source.pptx", Buffer.from(source));
  const result = await shell.exec("pptx slides import deck.pptx --source source.pptx --source-slides '[1]' --output -");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdoutBytes.length, 0);
  assert.ok(result.stderr.includes("unsupported-edit"));
  assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), target);
  assert.deepEqual(await readFuseFile(volume, "/work/source.pptx"), source);
});

test("pptx extracts exact closure bytes to the supplied virtual filesystem", async () => {
  const fixture = opaqueDeck();
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({ "/deck.pptx": Buffer.from(fixture.bytes) })) {
    if (content === null) await mkdirFusePath(volume, path, { recursive: true });
    else await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work", { recursive: true });
  await mkdirFusePath(fs, "/work/extracted objects", { recursive: true });
  await writeFuseFile(fs, "/work/deck.pptx", await readFuseFile(volume, "/deck.pptx"));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(pptxCommands({ engine: createPptxCommandEngine({ context: opaqueContext, maxOutputBytes: 131072, maxArgumentBytes: 8192 }) }));
  const result = await shell.exec("pptx objects extract deck.pptx --part /ppt/embeddings/capsule.bin --output-dir 'extracted objects' --allow-partial-output --json");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout);
  assert.equal(output.affected, 1);
  assert.equal(output.data.outputs.length, 3);
  for (const item of output.data.outputs) {
    assert.equal(item.name.includes("/"), false);
    const expected = fixture.members.find(member => `/${member.name}` === item.part)!.bytes;
    assert.deepEqual(await readFuseFile(fs, `/work/${item.path}`), expected);
  }
  assert.deepEqual(await readFuseFile(fs, "/work/deck.pptx"), fixture.bytes);
});
