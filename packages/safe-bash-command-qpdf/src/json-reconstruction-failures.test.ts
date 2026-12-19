import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, PdfRetainedDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

for (const mode of ["short", "read", "metadata", "mutation", "input-read", "quota", "cancel-refill", "cancel-cache", "memory"]) it(`cleans private JSON reconstruction after ${mode}`, async t => {
  const input = readFileSync(new URL("./fixtures/json-reconstruction/shared-raster-account.pdf", import.meta.url));
  const json = readFileSync(new URL("./fixtures/json-reconstruction/small-metadata-update.json", import.meta.url));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const sentinel = Buffer.from("existing output");
  await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/update.json", json); await writeFuseFile(fs, "/output.pdf", sentinel);
  const controller = new AbortController(), reason = new Error(`injected ${mode}`), memoryBudget = new PdfMemoryBudget(2 * 1024 * 1024);
  let target: FuseInode | undefined, metadata = 0, handles = 0, injected = false, held: (() => void) | undefined;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      if (target === undefined && new TextDecoder().decode(args[3].subarray(0, 5)) === "%PDF-") target = args[0];
      if (args[0] === target && mode === "quota") { injected = true; throw reason; }
      if (mode === "short") args[3] = args[3].subarray(0, 257);
      return fs.write!(...args);
    };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      if (args[0] === target && (mode === "read" || mode === "cancel-refill")) { injected = true; if (mode === "cancel-refill") controller.abort(reason); else throw reason; }
      if (mode === "short") args[3] = Math.min(args[3], 257);
      if (mode === "input-read" && target === undefined) { injected = true; throw reason; }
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
  if (mode === "cancel-cache") {
    const open = PdfRetainedDocument.open;
    t.mock.method(PdfRetainedDocument, "open", async (...args: Parameters<typeof open>) => {
      if (target !== undefined) {
        const source = args[0], read = source.read;
        let calls = 0;
        t.mock.method(source, "read", async (...readArgs: Parameters<typeof read>) => {
          if (++calls === 2) { injected = true; controller.abort(reason); }
          return read.call(source, ...readArgs);
        });
      }
      return open(...args);
    });
  }
  const carrier = createCommandArguments(["--update-from-json=/update.json", "/input.pdf", "/output.pdf"]), errors: Uint8Array[] = [];
  const execute = async () => createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, memoryBudget, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
  try {
    if (mode === "short") assert.equal((await execute()).exitCode, 0, Buffer.concat(errors).toString());
    else if (mode === "mutation") {
      assert.equal((await execute()).exitCode, 2);
      assert.match(Buffer.concat(errors).toString(), /changed after sealing/);
    } else await assert.rejects(execute, error => mode === "memory" ? error instanceof Error && error.message.includes("working-memory") : error === reason);
  } finally { held?.(); }
  assert.equal(injected, mode !== "short"); assert.equal(handles, 0); assert.equal(memoryBudget.liveBytes, 0);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.pdf")), input);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/update.json")), json);
  const output = await readFuseFile(fs, "/output.pdf");
  if (mode === "short") assert.deepEqual(PdfDocument.load(output).getMetadata(), PdfDocument.load(input).getMetadata());
  else assert.deepEqual(Buffer.from(output), sentinel);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
