import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosDict, cosName, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand } from "./index.js";

for (const flags of [[], ["-raw"], ["-raw", "-nopgbrk"], ["-layout"], ["-bbox"], ["-tsv"], ["-htmlmeta"], ["-urls"]]) for (const cancel of [false, true]) {
  test(`retained text releases decoded content before settling (${flags.join(" ")}, cancel=${cancel})`, async () => {
    // Exceed the resident decoded-stream buffer so this exercises backing reads.
    const content = new TextEncoder().encode("BT /F1 12 Tf 10 20 Td (hello) Tj ET\n%" + " ".repeat(65536));
    const document = PdfDocument.create(), page = document.addPage();
    dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: cosDict({
      Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
    }) }) }));
    dictSet(page.pageDict, "Contents", document.cos.allocateObject(cosStream(content)));
    const input = document.save(), sentinel = new TextEncoder().encode("QA destination sentinel");
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, "/output.txt", sentinel);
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
    const carrier = createCommandArguments([...flags, "/input.pdf", "/output.txt"]);
    const work = createPdftotextCommand().execute({
      command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    if (cancel) await assert.rejects(async () => await work, error => error === reason);
    else assert.equal((await work).exitCode, 0);
    assert.ok(decodedReads > 0);
    assert.equal(closed, true);
    assert.deepEqual((await readFuseDirectory(fs, "/scratch")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: "unrelated", type: "file" }]);
    assert.deepEqual(await readFuseFile(fs, "/scratch/unrelated"), sentinel);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    if (cancel) assert.deepEqual(await readFuseFile(fs, "/output.txt"), sentinel);
    else assert.match(new TextDecoder().decode(await readFuseFile(fs, "/output.txt")), /hello/);
  });
}
