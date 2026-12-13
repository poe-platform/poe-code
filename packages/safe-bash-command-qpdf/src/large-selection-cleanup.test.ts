import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

for (const mode of ["complete", "cancel", "output-limit"] as const) {
  it(`releases anonymous storage after large metadata-preserving selection: ${mode}`, async t => {
    t.mock.method(globalThis, "setTimeout", (callback: () => void) => { queueMicrotask(callback); return 0; });
    const document = PdfDocument.create();
    const tags = [];
    for (let page = 1; page <= 142; page++) {
      document.addPage([100 + page, 400]);
      tags.push(document.cos.allocateObject(cosDict({ Type: cosName("StructElem"), S: cosName("P"), ActualText: cosString(`Tag ${page}`) })));
    }
    const catalog = document.cos.resolveDict(document.cos.rootRef)!;
    const metadata = new TextEncoder().encode("<metadata>" + "retained ".repeat(16384) + "</metadata>");
    dictSet(catalog, "Metadata", document.cos.allocateObject(cosStream(metadata, { compress: false })));
    dictSet(catalog, "StructTreeRoot", document.cos.allocateObject(cosDict({ Type: cosName("StructTreeRoot"), K: cosArray(tags) })));
    const input = document.save();
    const previous = new Uint8Array([1, 2, 3]);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    await writeFuseFile(fs, "/out.pdf", previous);
    const controller = new AbortController(), reason = new Error("cancel spilled selection");
    const anonymous = new Map<FuseInode, { released: boolean; forgotten: number }>();
    let spilledBytes = 0;
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
        const entry = await target.createAnonymous!(...args);
        anonymous.set(entry.ino, { released: false, forgotten: 0 });
        return entry;
      };
      if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
        const written = await target.write!(...args);
        if (anonymous.has(args[0])) {
          spilledBytes += written;
          if (mode === "cancel" && spilledBytes > 0) controller.abort(reason);
        }
        return written;
      };
      if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
        await target.release(...args);
        const entry = anonymous.get(args[0]);
        if (entry) { assert.equal(entry.released, false); entry.released = true; }
      };
      if (key === "forget") return async (...args: Parameters<FuseFileSystem["forget"]>) => {
        await target.forget(...args);
        const entry = anonymous.get(args[0]);
        if (entry) entry.forgotten += args[1];
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const quota = createQuotaFuseFileSystem(guarded, { maxOpenFiles: 32, maxFileBytes: 50 * 1024 * 1024 });
    const carrier = createCommandArguments(["in.pdf", "--pages", ".", "1,72,142", "--", "out.pdf"]);
    const run = async () => createQpdfCommand({ limits: { maxInputBytes: input.length, maxOutputBytes: mode === "output-limit" ? 1 : 1024 * 1024 } }).execute({
      command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: quota, signal: controller.signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    try {
      if (mode === "complete") {
        assert.equal((await run()).exitCode, 0);
        const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
        assert.equal(output.getPageCount(), 3);
        assert.deepEqual([0, 1, 2].map(page => output.getPage(page).getSize().width), [101, 172, 242]);
        const root = output.cos.resolveDict(output.cos.rootRef)!;
        const retained = output.cos.resolve(dictGet(root, "Metadata"));
        assert.equal(retained?.kind, "stream");
        if (retained?.kind === "stream") assert.deepEqual(output.cos.decodeStream(retained), metadata);
        assert.ok(output.cos.resolveDict(dictGet(root, "StructTreeRoot")));
      } else {
        await assert.rejects(run, error => mode === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("byte limit exceeded"));
        assert.deepEqual(await readFuseFile(fs, "/out.pdf"), previous);
      }
      if (mode !== "output-limit") assert.ok(spilledBytes > 0, "exercise real anonymous writes before checking cleanup");
      assert.ok(anonymous.size > 0);
      for (const entry of anonymous.values()) assert.deepEqual(entry, { released: true, forgotten: 1 });
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    } finally {
      await quota.destroy();
      await fs.destroy();
    }
  });
}
