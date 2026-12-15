import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosStream, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftoppmCommand, createPdftocairoCommand } from "./index.js";

for (const [command, create, flags, output] of [
  ["pdftoppm", createPdftoppmCommand, ["-png", "-singlefile", "-r", "72"], "/output.png"],
  ["pdftocairo", createPdftocairoCommand, ["-png", "-singlefile", "-r", "72"], "/output.png"],
  ["pdftocairo", createPdftocairoCommand, ["-ps", "-r", "72"], "/output.ps"],
  ["pdftocairo", createPdftocairoCommand, ["-eps", "-r", "72"], "/output.eps"],
] as const) for (const cancel of [false, true]) {
  test(`raster releases decoded content before settling (${command} ${flags[0]}, cancel=${cancel})`, async () => {
    const content = new TextEncoder().encode("%" + " ".repeat(65536) + "\n1 0 0 rg 0 0 16 16 re f");
    const document = PdfDocument.create(), page = document.addPage([16, 16]);
    dictSet(page.pageDict, "Contents", document.cos.allocateObject(cosStream(content)));
    const input = document.save(), sentinel = new TextEncoder().encode("QA destination sentinel");
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, output, sentinel);
    await writeFuseFile(fs, "/scratch/unrelated", sentinel);
    const controller = new AbortController(), reason = new Error("cancel decoded content");
    let decodedReads = 0, closed = false;
    const anonymous = new Set<FuseFileHandle>(), decoded = new Set<FuseFileHandle>();
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
        const entry = await target.createAnonymous!(...args); anonymous.add(entry.fh); return entry;
      };
      if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
        const bytes = await target.read(...args);
        if (anonymous.has(args[1]) && (await target.getattr(args[0], args[1])).size === BigInt(content.length)) {
          decoded.add(args[1]); decodedReads++;
          if (cancel) { controller.abort(reason); await new Promise<void>(resolve => setImmediate(resolve)); }
        }
        return bytes;
      };
      if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
        await target.release(...args); anonymous.delete(args[1]); if (decoded.has(args[1])) closed = true;
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const carrier = createCommandArguments([...flags, "/input.pdf", output.endsWith(".png") ? output.slice(0, -4) : output]);
    const work = create().execute({
      command, args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    if (cancel) await assert.rejects(async () => await work, error => error === reason);
    else assert.equal((await work).exitCode, 0);
    assert.ok(decodedReads > 0);
    assert.equal(closed, true);
    assert.deepEqual((await readFuseDirectory(fs, "/scratch")).map(({ name, type }) => ({ name, type })), [{ name: new TextEncoder().encode("unrelated"), type: "file" }]);
    assert.deepEqual(await readFuseFile(fs, "/scratch/unrelated"), sentinel);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    if (cancel) assert.deepEqual(await readFuseFile(fs, output), sentinel);
    else if (output.endsWith(".png")) {
      const image = decodePng(await readFuseFile(fs, output));
      assert.deepEqual([image.width, image.height], [16, 16]);
      assert.deepEqual(Array.from(image.data.slice(0, 4)), [255, 0, 0, 255]);
    } else assert.match(new TextDecoder().decode(await readFuseFile(fs, output)), /%%EOF/);
  });
}
