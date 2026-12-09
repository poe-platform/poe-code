import { createMemoryFuseFileSystem, linkFusePath, mkdirFusePath, readFuseFile, removeFusePath, renameFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";
import * as sdk from "../../src/sdk.js";
import { admitPackageInventory } from "../../../safe-bash-docx-engine/src/pack-inventory.js";
import { textContext, textFixture, paragraph } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";

const encoder = new TextEncoder();
async function hash(bytes: Uint8Array) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)))].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function input(strict = false) {
  const original = await sdk.readDocumentArchive(await textFixture(paragraph("  Coastal survey  "), {}, strict), textContext);
  const types = original.members.find(m => m.name === "[Content_Types].xml")!;
  const bytes = encoder.encode(new TextDecoder().decode(types.bytes).replace("</Types>", '<Default Extension="bin" ContentType="application/octet-stream"/></Types>'));
  const archive = { ...original, members: original.members.map(m => m === types ? { ...m, bytes } : m).concat([{ name: "custom/海岸-é.bin", bytes: new Uint8Array([0, 255, 128, 17]), directory: false, modified: new Date("1980-01-01Z") }]) };
  const chunks: Uint8Array[] = [];
  await sdk.writeArchive(archive, { async write(b) { chunks.push(b.slice()); } }, { order: "input", compression: "store" }, textContext);
  return { bytes: new Uint8Array(Buffer.concat(chunks)), archive };
}
async function tree(pretty = false, strict = false) {
  const fs = createMemoryFuseFileSystem(), source = await input(strict); onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/keep.txt", encoder.encode("retained"));
  await sdk.extractDocumentArchive(source.bytes, { outputDir: "/tree", allowPartialOutput: true, pretty }, { ...textContext, filesystem: fs });
  const inventory = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/tree/manifest.json")));
  return { fs, inventory, ...source };
}
const pack = (inventory: unknown, fs: FuseFileSystem, options: sdk.DocxOperationArguments<"pack"> = { output: "/packed.docx" }, directory: string | null = "/tree", signal = textContext.signal) =>
  sdk.packDocumentArchive(inventory, options, { ...textContext, signal, filesystem: fs, ...(directory === null ? {} : { inventoryDirectory: directory }) });

describe("explicit archive packing", () => {
  it.each([false, true])("extracts edits and packs with independently reopened unaffected payloads; strict %s", async strict => {
    const { fs, inventory, archive } = await tree(false, strict);
    const path = "/tree/word/document.xml";
    const edited = encoder.encode(new TextDecoder().decode(await readFuseFile(fs, path)).replace("Coastal survey", "Harbor observations"));
    await writeFuseFile(fs, path, edited);
    const entry = inventory.entries.find((e: { path: string }) => e.path === "word/document.xml");
    entry.bytes = edited.length; entry.sha256 = await hash(edited);
    await writeFuseFile(fs, "/tree/unlisted.bin", encoder.encode("Do not import"));
    expect(await pack(inventory, fs)).toMatchObject({ changed: true, dryRun: false, output: { path: "/packed.docx" } });
    const reopened = await sdk.readDocumentArchive(await readFuseFile(fs, "/packed.docx"), textContext);
    expect(reopened.kind).toBe(archive.kind); expect(reopened.dialect).toBe(strict ? "strict" : "transitional");
    expect(reopened.members.map(m => m.name)).toEqual([...archive.members.map(m => m.name)].sort());
    for (const member of reopened.members) expect(member.bytes).toEqual(member.name === "word/document.xml" ? edited : archive.members.find(m => m.name === member.name)!.bytes);
    expect(reopened.comment).toHaveLength(0);
    expect(reopened.members.every(m => m.modified.toISOString() === "1980-01-01T00:00:00.000Z")).toBe(true);
  });
  it("retains pretty XML text whitespace and every supplied display payload", async () => {
    const { fs, inventory } = await tree(true);
    await pack(inventory, fs);
    const reopened = await sdk.readDocumentArchive(await readFuseFile(fs, "/packed.docx"), textContext);
    for (const member of reopened.members) expect(member.bytes).toEqual(await readFuseFile(fs, "/tree/" + member.name));
    expect((await sdk.extractDocumentText(await readFuseFile(fs, "/packed.docx"), textContext)).text).toBe("  Coastal survey  ");
  });
  it("rejects a stale hash before publication", async () => {
    const { fs, inventory } = await tree();
    await writeFuseFile(fs, "/tree/word/document.xml", encoder.encode("changed"));
    await expect(pack(inventory, fs)).rejects.toThrow();
    await expect(statFusePath(fs, "/packed.docx", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
  });
  it.each(["_rels/.rels", "word/document.xml"])("rejects missing graph payload %s", async name => {
    const { fs, inventory } = await tree();
    inventory.entries = inventory.entries.filter((e: { path: string }) => e.path !== name);
    await expect(pack(inventory, fs)).rejects.toMatchObject({ code: "invalid-package" });
    await expect(statFusePath(fs, "/packed.docx", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
  });
  it.each(["word/../document.xml", "word\\document.xml", "word/%2Fdocument.xml", "/outside.xml"])("rejects unsafe relative VFS path %s", async path => {
    const { fs, inventory } = await tree(); inventory.entries[0].path = path;
    await expect(pack(inventory, fs)).rejects.toThrow();
  });
  it("rejects symlink files and ancestors without reading their targets", async () => {
    for (const ancestor of [false, true]) {
      const { fs, inventory } = await tree();
      await mkdirFusePath(fs, "/outside");
      await writeFuseFile(fs, "/outside/document.xml", await readFuseFile(fs, "/tree/word/document.xml"));
      if (ancestor) { await renameFusePath(fs, "/tree/word", "/saved"); await symlinkFusePath(fs, "/outside", "/tree/word"); }
      else { await removeFusePath(fs, "/tree/word/document.xml"); await symlinkFusePath(fs, "/outside/document.xml", "/tree/word/document.xml"); }
      const core = fs, read = core.read.bind(core); let targetRead = false;
      core.read = async (...args) => { targetRead = true; return read(...args); };
      await expect(pack(inventory, fs)).rejects.toThrow(); expect(targetRead).toBe(false);
    }
  });
  it("rejects unsupported VFS kinds", async () => {
    const { fs, inventory } = await tree(), core = fs, lookup = core.lookup.bind(core);
    core.lookup = async (...args) => { const entry = await lookup(...args); return new TextDecoder().decode(args[1]) === "document.xml" ? { ...entry, attr: { ...entry.attr, type: "fifo" } } : entry; };
    await expect(pack(inventory, fs)).rejects.toThrow();
  });
  it.each(["/tree/output.docx", "/tree/word/output.docx"])("rejects output inside input tree %s even with force", async output => {
    const { fs, inventory } = await tree();
    await expect(pack(inventory, fs, { output, force: true })).rejects.toMatchObject({ code: "conflict" });
    await expect(statFusePath(fs, output, { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("requires sorted unique records and exact content types", async () => {
    for (const change of [(i: { entries: unknown[] }) => i.entries.reverse(), (i: { entries: { contentType: string }[] }) => i.entries.push(i.entries[0]!), (i: { entries: { contentType: string }[] }) => { i.entries[0]!.contentType = "application/octet-stream"; }]) {
      const { fs, inventory } = await tree(); change(inventory);
      await expect(pack(inventory, fs)).rejects.toThrow();
    }
  });
  it("rejects conflicts and abort without changing existing output", async () => {
    const { fs, inventory } = await tree(); await writeFuseFile(fs, "/packed.docx", encoder.encode("keep"));
    await expect(pack(inventory, fs)).rejects.toMatchObject({ code: "conflict" });
    const controller = new AbortController(); controller.abort();
    await expect(pack(inventory, fs, { output: "/packed.docx", force: true }, "/tree", controller.signal)).rejects.toMatchObject({ code: "cancelled" });
    expect(new TextDecoder().decode(await readFuseFile(fs, "/packed.docx"))).toBe("keep");
  });
  it("dry runs with no mutation and retains template kind", async () => {
    const { fs, inventory } = await tree();
    const types = inventory.entries.find((e: { path: string }) => e.path === "[Content_Types].xml");
    const changed = encoder.encode(new TextDecoder().decode(await readFuseFile(fs, "/tree/[Content_Types].xml")).replace("document.main+xml", "template.main+xml"));
    await writeFuseFile(fs, "/tree/[Content_Types].xml", changed); types.bytes = changed.length; types.sha256 = await hash(changed); inventory.kind = "dotx";
    inventory.entries.find((e: { path: string }) => e.path === "word/document.xml").contentType = "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml";
    await expect(pack(inventory, fs, { output: "/packed.dotx", kind: "docx" })).rejects.toThrow();
    expect(await pack(inventory, fs, { dryRun: true })).toMatchObject({ dryRun: true, output: null });
    await pack(inventory, fs, { output: "/packed.dotx" });
    expect((await sdk.readDocumentArchive(await readFuseFile(fs, "/packed.dotx"), textContext)).kind).toBe("dotx");
  });
  it("admits stdin records only as explicit absolute VFS paths", async () => {
    const { fs, inventory } = await tree();
    await expect(pack(inventory, fs, { output: "/packed.docx" }, null)).rejects.toThrow();
    for (const e of inventory.entries) e.path = "/tree/" + e.path;
    await pack(inventory, fs, { output: "/packed.docx" }, null);
  });
  it("exports CLI packing and schema support with inventory terminology", async () => {
    const { fs } = await tree(), chunks: Uint8Array[] = [];
    const result = await sdk.createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({ args: ["pack", "tree/manifest.json", "-o", "packed.docx", "--json"].map(w => encoder.encode(w)), cwd: "/", filesystem: fs, stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write(b) { chunks.push(b.slice()); } }, stderr: { async write() {} }, signal: textContext.signal });
    expect(result.exitCode).toBe(0); expect(JSON.parse(Buffer.concat(chunks).toString())).toMatchObject({ operation: "pack", affected: 1, ok: true });
    expect(sdk.getDocxDiscovery({ operation: "schema", inputs: [], options: { operation: "pack" } })!.data).toMatchObject({ operations: [{ id: "pack", support: "edit", featureIds: ["F01", "F50"] }] });
    expect(sdk.getDocxDiscovery({ operation: "help", inputs: [], options: { operation: "pack" } })!.human).toContain("docx pack INVENTORY");
  });
});

it("admits opaque bytes independently of the XML part ceiling", () => {
  const inventory = { version: 1, kind: "docx", dialect: "transitional", entries: [{ part: "/custom/data.bin", path: "custom/data.bin", contentType: "application/octet-stream", bytes: 101, sha256: "0".repeat(64) }] };
  expect(() => admitPackageInventory(inventory, new sdk.DocumentBudget({ xmlPartBytes: 100 }), false)).not.toThrow();
});
it("rejects custom inventory prototypes without invoking callbacks", async () => {
  const { fs, inventory } = await tree(); let calls = 0;
  class Entries extends Array<unknown> { override map<U>(callback: (value: unknown, index: number, array: unknown[]) => U): U[] { calls++; return super.map(callback); } }
  inventory.entries = Entries.from(inventory.entries);
  await expect(pack(inventory, fs)).rejects.toThrow(); expect(calls).toBe(0);
});
it("rejects file/directory namespace conflicts before payload reads", async () => {
  const { fs, inventory } = await tree();
  inventory.directories = ["word/document.xml/empty"];
  let reads = 0; const core = fs, read = core.read.bind(core); core.read = async (...args) => { reads++; return read(...args); };
  await expect(pack(inventory, fs)).rejects.toThrow(); expect(reads).toBe(0);
});

it("exposes the full packing inventory record schema", () => {
  expect(sdk.getDocxOperationSchema("pack")).toMatchObject({ $defs: { PackageInventoryV1: { required: ["version", "kind", "dialect", "entries"], properties: { entries: { items: { required: ["part", "path", "contentType", "bytes", "sha256"], additionalProperties: false } } } } } });
});

it("rejects force output aliases of every admitted input payload", async () => {
  const { fs, inventory } = await tree();
  await linkFusePath(fs, "/tree/word/document.xml", "/alias.docx");
  await expect(pack(inventory, fs, { output: "/alias.docx", force: true })).rejects.toMatchObject({ code: "conflict" });
});
it("rejects inconsistent VFS ancestor spellings before reading", async () => {
  const { fs, inventory } = await tree();
  inventory.entries.find((e: { path: string }) => e.path === "word/document.xml").path = "Word/document.xml";
  let reads = 0; const core = fs, read = core.read.bind(core); core.read = async (...args) => { reads++; return read(...args); };
  await expect(pack(inventory, fs)).rejects.toThrow(); expect(reads).toBe(0);
});

it("enforces explicit directory depth before namespace work or payload reads", async () => {
  const { fs, inventory } = await tree(); inventory.directories = ["custom/one/two/three"];
  let reads = 0; const core = fs, read = core.read.bind(core); core.read = async (...args) => { reads++; return read(...args); };
  await expect(sdk.packDocumentArchive(inventory, { output: "/packed.docx" }, { ...textContext, limits: { ...textContext.limits, maxDepth: 3 }, filesystem: fs, inventoryDirectory: "/tree" })).rejects.toMatchObject({ code: "limit-exceeded" });
  expect(reads).toBe(0);
});

it.each(["symlink", "fifo"] as const)("admits every payload kind before reading any bytes: %s", async kind => {
  const { fs, inventory } = await tree();
  const core = fs, lookup = core.lookup.bind(core), read = core.read.bind(core);
  core.lookup = async (...args) => { const entry = await lookup(...args); return new TextDecoder().decode(args[1]) === "document.xml" ? { ...entry, attr: { ...entry.attr, type: kind } } : entry; };
  let reads = 0;
  core.read = async (...args) => { reads++; return read(...args); };
  await expect(pack(inventory, fs)).rejects.toMatchObject({ code: "invalid-container" });
  expect(reads).toBe(0);
});
