import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, createQuotaFuseFileSystem, createS3FuseFileSystem, createS3Transport, MockS3Client } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, streamZipArchive } from "./zip-format.js";
import { publishZip, ZipScope } from "./zip/safety.js";
import { createZipScratchFactory } from "./zip/scratch.js";

const bytes = (text: string) => new TextEncoder().encode(text);
function context(fs: FuseFileSystem, signal = new AbortController().signal): CommandContext {
  return { command: "zip", args: [], cwd: "/", env: {}, fs, signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} } };
}

for (const mounted of [false, true]) for (const quota of [undefined, {}, { maxOpenFiles: 32 }, { maxFileBytes: 1024 ** 3 }, { maxBytes: 1024 ** 2 }]) {
  test(`lazy ZIP creation, update and DOCX repack mounted=${mounted} quota=${JSON.stringify(quota)}`, { timeout: 1500 }, async () => {
    const memory = createMemoryFuseFileSystem();
    const backing = mounted ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }]) : memory;
    const fs = quota ? createQuotaFuseFileSystem(backing, quota) : backing;
    const scope = new ZipScope(context(fs, AbortSignal.timeout(1000)), settings({}));
    const factory = createZipScratchFactory(scope, "/");
    const publish = async (path: string, names: string[]) => {
      const entries = await Promise.all(names.map(async name => makeZipEntry(name, await readFuseFile(fs, `/${name}`), {
        modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false,
      }, scope.limits, scope.context.signal, 0)));
      await publishZip(scope, { output: path, parent: "/", parentName: "/", parentStat: (await scope.stat("/"))!,
        existing: await scope.stat(path), source: streamZipArchive({ entries, comment: new Uint8Array() }, scope.limits, scope.context.signal, false, false, true, factory) });
      return readZipArchive(await readFuseFile(fs, path), scope.limits, scope.context.signal);
    };
    try {
      await writeFuseFile(fs, "/note.txt", bytes("Hello"));
      let archive = await publish("/out.zip", ["note.txt"]);
      assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, scope.limits, scope.context.signal), {}), bytes("Hello"));
      await writeFuseFile(fs, "/note.txt", bytes("Updated"));
      archive = await publish("/out.zip", ["note.txt"]);
      assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, scope.limits, scope.context.signal), {}), bytes("Updated"));
      await mkdirFusePath(fs, "/word");
      await writeFuseFile(fs, "/[Content_Types].xml", bytes('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'));
      await writeFuseFile(fs, "/word/document.xml", bytes('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>'));
      archive = await publish("/document.docx", ["[Content_Types].xml", "word/document.xml"]);
      for (const entry of archive.entries) await writeFuseFile(fs, `/${entry.name}`, await collectBytes(decodeZipEntry(entry, scope.limits, scope.context.signal), {}));
      const edited = bytes(new TextDecoder().decode(await readFuseFile(fs, "/word/document.xml")).replace("Hello", "Edited"));
      await writeFuseFile(fs, "/word/document.xml", edited);
      archive = await publish("/document.docx", ["[Content_Types].xml", "word/document.xml"]);
      const document = archive.entries.find(entry => entry.name === "word/document.xml")!;
      assert.deepEqual(await collectBytes(decodeZipEntry(document, scope.limits, scope.context.signal), {}), edited);
    } finally { await factory.close(); await scope.close(); await fs.destroy(); }
  });
}

for (const mounted of [false, true]) for (const failure of ["total", "file", "handles", "commit", "abort"] as const) {
  test(`lazy publication preserves destination and releases scratch on ${failure}, mounted=${mounted}`, { timeout: 1500 }, async () => {
    const memory = createMemoryFuseFileSystem();
    const backing = mounted ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }]) : memory;
    const fs = createQuotaFuseFileSystem(backing, failure === "total" ? { maxBytes: 8 }
      : failure === "file" ? { maxFileBytes: 3 } : failure === "handles" ? { maxOpenFiles: 1 }
      : failure === "commit" ? { maxBytes: 6 } : { maxBytes: 16, maxOpenFiles: 2 });
    await writeFuseFile(fs, "/out.zip", bytes("old"));
    const controller = new AbortController();
    const scope = new ZipScope(context(fs, controller.signal), settings({}));
    const reason = new Error("cancel lazy archive");
    let started = false, retired = false;
    const source = (async function* () {
      started = true;
      const scratch = await fs.createAnonymous!(fs.root, 0o600, { signal: controller.signal });
      try {
        await fs.write!(scratch.ino, scratch.fh, 0n, bytes(failure === "commit" ? "x" : "data"), { signal: controller.signal });
        yield bytes("ok");
        if (failure === "abort") controller.abort(reason);
      } finally {
        await fs.release(scratch.ino, scratch.fh);
        await fs.forget(scratch.ino, 1);
        retired = true;
      }
    })();
    try {
      await assert.rejects(publishZip(scope, { output: "/out.zip", parent: "/", parentName: "/", parentStat: (await scope.stat("/"))!,
        existing: await scope.stat("/out.zip"), source }), failure === "abort" ? error => error === reason
        : { code: failure === "file" ? "EFBIG" : failure === "handles" ? "EMFILE" : "ENOSPC" });
      assert.equal(started, true);
      assert.equal(retired, failure !== "handles");
      assert.deepEqual(await readFuseFile(fs, "/out.zip"), bytes("old"));
    } finally { await scope.close(); }
    // This needs both the bytes and handle admission returned by failed staging.
    const probe = await fs.createAnonymous!(fs.root, 0o600);
    await fs.write!(probe.ino, probe.fh, 0n, bytes("abc"));
    await fs.release(probe.ino, probe.fh);
    await fs.forget(probe.ino, 1);
    await fs.destroy();
  });
}


for (const outcome of ["complete", "source-error", "abort"] as const) test(`S3 publication without anonymous storage: ${outcome}`, async () => {
  const fs = createS3FuseFileSystem({ bucket: "test", transport: createS3Transport(new MockS3Client({ buckets: ["test"] }), { conditionalPut: true, streamingRead: true, streamingWrite: true }) });
  const controller = new AbortController();
  const scope = new ZipScope(context(fs, controller.signal), settings({}));
  const failure = new Error("stop archive source");
  let retired = false;
  try {
    await writeFuseFile(fs, "/out.zip", bytes("old"));
    const entry = await makeZipEntry("note.txt", bytes("hello"), { modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false }, scope.limits, controller.signal, 0);
    const source = (async function* () {
      try {
        for await (const chunk of streamZipArchive({ entries: [entry], comment: new Uint8Array() }, scope.limits, controller.signal)) {
          yield chunk;
          if (outcome === "source-error") throw failure;
          if (outcome === "abort") controller.abort(failure);
        }
      } finally { retired = true; }
    })();
    const publication = publishZip(scope, { output: "/out.zip", parent: "/", parentName: "/", parentStat: (await scope.stat("/"))!, existing: await scope.stat("/out.zip"), source });
    if (outcome === "complete") {
      await publication;
      const archive = await readZipArchive(await readFuseFile(fs, "/out.zip"), scope.limits, controller.signal);
      assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, scope.limits, controller.signal), {}), bytes("hello"));
    } else {
      await assert.rejects(publication, error => error === failure);
      assert.deepEqual(await readFuseFile(fs, "/out.zip"), bytes("old"));
    }
    assert.equal(retired, true);
  } finally { await scope.close(); await fs.destroy(); }
});
