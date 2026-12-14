import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

for (const mode of ["read", "metadata", "mutation", "quota", "cancel", "memory"]) it(`preserves input and output after private re-encryption ${mode} failure`, async () => {
  const doc = PdfDocument.create(); doc.addPage().setRawContentStream("0 0 10 10 re f\n");
  const input = doc.save({ encrypt: { userPassword: "reader", revision: 6 } }), sentinel = new TextEncoder().encode("existing output");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/output.pdf", sentinel);
  const controller = new AbortController(), reason = new Error(`injected ${mode}`), memoryBudget = new PdfMemoryBudget(2097152);
  let target: FuseInode | undefined, metadata = 0, handles = 0, injected = false, held: (() => void) | undefined;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      if (target === undefined && new TextDecoder().decode(args[3].subarray(0, 5)) === "%PDF-") target = args[0];
      if (args[0] === target && mode === "quota") { injected = true; throw reason; }
      return fs.write!(...args);
    };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      if (args[0] === target && (mode === "read" || mode === "cancel")) { injected = true; if (mode === "cancel") controller.abort(reason); else throw reason; }
      return fs.read(...args);
    };
    if (key === "getattr") return async (...args: Parameters<FuseFileSystem["getattr"]>) => {
      const stat = await fs.getattr(...args);
      if (args[0] === target && ++metadata === 2) {
        if (mode === "metadata") { injected = true; throw reason; }
        if (mode === "mutation") { injected = true; return { ...stat, size: stat.size + 1n }; }
        if (mode === "memory") { injected = true; held = memoryBudget.reserve(memoryBudget.maxMemoryBytes - memoryBudget.liveBytes); }
      }
      return stat;
    };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const result = await fs.open(...args); handles++; return result; };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const result = await fs.createAnonymous!(...args); handles++; return result; };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { await fs.release(...args); handles--; };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const carrier = createCommandArguments(["--password=reader", "/input.pdf", "/output.pdf"]);
  const errors: Uint8Array[] = [];
  try {
    const execute = async () => createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, memoryBudget, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
    if (mode === "mutation") {
      assert.equal((await execute()).exitCode, 2);
      assert.equal(Buffer.concat(errors).toString(), "qpdf: Retained PDF source changed after sealing\n");
    } else await assert.rejects(execute, error => mode === "memory" ? error instanceof Error && error.message.includes("working-memory") : error === reason);
  } finally { held?.(); }
  assert.equal(injected, true); assert.equal(handles, 0); assert.equal(memoryBudget.liveBytes, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  assert.deepEqual(await readFuseFile(fs, "/output.pdf"), sentinel);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
