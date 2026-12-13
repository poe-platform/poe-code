import { expect, it, onTestFinished, vi } from "vitest";
import {
  createMemoryFuseFileSystem, createMountFuseFileSystem, createOverlayFuseFileSystem,
  resolveFusePath, linkFusePath, mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile,
  type FuseFileSystem, type FuseStat
} from "@poe-code/safe-fs/core";
import { registerFuseIdentity, resolveFuseIdentity, rootFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createDocumentArchive, publishDocumentArchive, publishDocumentFiles, extractDocumentArchive, packDocumentArchive } from "./index.js";
import { textContext, textFixture, paragraph } from "../tests/fixtures/text.js";

const encoding = { order: "input", compression: "store" } as const;
const guard = Uint8Array.of(1, 2, 3);
async function fixture(proof = true, display = false, view = "direct") {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await writeFuseFile(memory, "/input", guard);
  await writeFuseFile(memory, "/output", guard);
  await linkFusePath(memory, "/input", "/alias");
  let core = memory;
  if (view === "mount") core = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }]);
  if (view === "rooted") {
    const root = createMemoryFuseFileSystem();
    onTestFinished(() => root.destroy());
    const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/docs", core: memory, readOnly: false }]);
    onTestFinished(() => mounted.destroy());
    const retained = await resolveFusePath(mounted, "/docs");
    onTestFinished(() => retained.forget());
    core = rootFuseFileSystem(mounted, retained);
  }
  if (view === "overlay") {
    const lower = createMemoryFuseFileSystem();
    onTestFinished(() => lower.destroy());
    core = createOverlayFuseFileSystem({ upper: memory, lower });
  }
  if (core !== memory && view !== "rooted") onTestFinished(() => core.destroy());
  const metadata = (attr: FuseStat) => {
    const copy = { ...attr };
    if (!display) { delete copy.identityDomain; delete copy.dev; delete copy.ino; }
    return copy;
  };
  const fs: FuseFileSystem = {
    ...core,
    async lookup(...args) { const entry = await core.lookup(...args); return { ...entry, attr: metadata(entry.attr) }; },
    async getattr(...args) { return metadata(await core.getattr(...args)); }
  };
  delete fs.sameInode;
  if (proof) {
    if (view === "rooted") fs.sameInode = core.sameInode!;
    else registerFuseIdentity(fs, (ino, options) => resolveFuseIdentity(core, ino, options));
  }
  return { fs, memory };
}
async function publish(fs: FuseFileSystem, output = "/output") {
  const input = { path: "/input", stat: await statFusePath(fs, "/input") };
  return publishDocumentArchive(await createDocumentArchive({}, textContext), { input, output, force: true },
    { ...textContext, filesystem: fs, encoding });
}

it.each([true, false])("overwrites distinct native targets and creates byte-identical fresh output with display metadata=%s", async display => {
  const { fs } = await fixture(true, display);
  await publish(fs);
  await publish(fs, "/fresh");
  expect(await readFuseFile(fs, "/output")).toEqual(await readFuseFile(fs, "/fresh"));
  expect(await readFuseFile(fs, "/input")).toEqual(guard);
});

it.each(["direct", "mount", "rooted", "overlay"])("retains native distinctness and alias rejection through %s views", async view => {
  const { fs } = await fixture(true, false, view);
  for (const output of ["/input", "/alias"]) {
    await expect(publish(fs, output)).rejects.toMatchObject({ code: "conflict", published: [] });
    expect(await readFuseFile(fs, output)).toEqual(guard);
  }
  await publish(fs);
  expect((await readFuseFile(fs, "/output")).length).toBeGreaterThan(guard.length);
});

it.each([false, true])("rejects absent native proof even with plausible display metadata=%s", async display => {
  const { fs } = await fixture(false, display);
  await expect(publish(fs)).rejects.toMatchObject({ code: "unsupported-publication", published: [] });
  expect(await readFuseFile(fs, "/output")).toEqual(guard);
});

it("rejects stale source revisions without relying on display metadata", async () => {
  const { fs } = await fixture();
  const input = { path: "/input", stat: await statFusePath(fs, "/input") };
  await writeFuseFile(fs, "/input", Uint8Array.of(9));
  await expect(publishDocumentArchive(await createDocumentArchive({}, textContext), { input, output: "/output", force: true },
    { ...textContext, filesystem: fs, encoding })).rejects.toMatchObject({ code: "conflict", published: [] });
  expect(await readFuseFile(fs, "/output")).toEqual(guard);
});

it("cancels during native identity comparison before publication", async () => {
  const { fs } = await fixture();
  const controller = new AbortController(), compare = fs.sameInode!;
  vi.spyOn(fs, "sameInode").mockImplementation(async (...args) => { const result = await compare(...args); controller.abort("stop"); return result; });
  const commit = vi.spyOn(fs, "publish");
  const input = { path: "/input", stat: await statFusePath(fs, "/input") };
  await expect(publishDocumentArchive(await createDocumentArchive({}, textContext), { input, output: "/output", force: true },
    { ...textContext, signal: controller.signal, filesystem: fs, encoding })).rejects.toMatchObject({ code: "cancelled", published: [] });
  expect(commit).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/output")).toEqual(guard);
});

it("preflights extraction targets using native identity before publishing any file", async () => {
  const { fs } = await fixture();
  await mkdirFusePath(fs, "/extract");
  await writeFuseFile(fs, "/extract/a", guard);
  await linkFusePath(fs, "/extract/a", "/extract/b");
  const files = ["a", "b"].map(name => ({ path: "/extract/" + name, bytes: Uint8Array.of(9) }));
  await expect(publishDocumentFiles(files, { force: true, allowPartialOutput: true }, { ...textContext, filesystem: fs }))
    .rejects.toMatchObject({ code: "unsupported-publication", published: [] });
  expect(await readFuseFile(fs, "/extract/a")).toEqual(guard);
  await writeFuseFile(fs, "/extract/c", guard);
  await publishDocumentFiles([files[0]!, { ...files[1]!, path: "/extract/c" }], { force: true, allowPartialOutput: true }, { ...textContext, filesystem: fs });
  expect(await readFuseFile(fs, "/extract/c")).toEqual(Uint8Array.of(9));
});


it("packs over a proven-distinct existing output and rejects payload aliases without display metadata", async () => {
  const { fs } = await fixture();
  const input = await textFixture(paragraph("Keep source"));
  await extractDocumentArchive(input, { outputDir: "/tree", allowPartialOutput: true }, { ...textContext, filesystem: fs });
  const inventory = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/tree/manifest.json")));
  const context = { ...textContext, filesystem: fs, inventoryDirectory: "/tree" };
  await packDocumentArchive(inventory, { output: "/output", force: true }, context);
  expect((await readFuseFile(fs, "/output")).length).toBeGreaterThan(guard.length);
  const payload = "/tree/" + inventory.entries[0].path;
  const original = await readFuseFile(fs, payload);
  await linkFusePath(fs, payload, "/payload-alias");
  await expect(packDocumentArchive(inventory, { output: "/payload-alias", force: true }, context)).rejects.toMatchObject({ code: "conflict" });
  expect(await readFuseFile(fs, payload)).toEqual(original);
  vi.spyOn(fs, "sameInode").mockResolvedValue(undefined);
  const before = await readFuseFile(fs, "/output");
  await expect(packDocumentArchive(inventory, { output: "/output", force: true }, context)).rejects.toMatchObject({ code: "unsupported-publication" });
  expect(await readFuseFile(fs, "/output")).toEqual(before);
});


it("rejects a symlink input alias using native identity without display metadata", async () => {
  const { fs } = await fixture();
  await symlinkFusePath(fs, "/output", "/linked-input");
  const input = { path: "/linked-input", stat: await statFusePath(fs, "/linked-input", { followFinal: false }) };
  await expect(publishDocumentArchive(await createDocumentArchive({}, textContext), { input, output: "/output", force: true },
    { ...textContext, filesystem: fs, encoding })).rejects.toMatchObject({ code: "conflict", published: [] });
  expect(await readFuseFile(fs, "/output")).toEqual(guard);
});
