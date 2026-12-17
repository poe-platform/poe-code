import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

for (const mode of ["preserve", "plaintext", "decrypt"]) it(`bounds private SS-5 re-encryption metadata checks: ${mode}`, async t => {
  const input = await readFile(new URL(`./fixtures/ss5-${mode === "plaintext" ? "clear" : "encrypted"}-linear.pdf`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", input);
  const stats = new Map<FuseInode, { size: bigint; calls: number }>();
  let total = 0, handles = 0;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "getattr") return async (...args: Parameters<FuseFileSystem["getattr"]>) => {
      const stat = await fs.getattr(...args); total++;
      const entry = stats.get(args[0]) ?? { size: stat.size, calls: 0 }; entry.size = stat.size; entry.calls++; stats.set(args[0], entry);
      return stat;
    };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const result = await fs.open(...args); handles++; return result; };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const result = await fs.createAnonymous!(...args); handles++; return result; };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { await fs.release(...args); handles--; };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const carrier = createCommandArguments(["--qdf", "--object-streams=disable", ...(mode === "decrypt" ? ["--decrypt"] : []), "/input.pdf", "/output.pdf"]);
  const errors: Uint8Array[] = [];
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  assert.equal(handles, 0);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.pdf")), input);
  const output = await readFuseFile(fs, "/output.pdf");
  const parsed = PdfDocument.load(output), original = PdfDocument.load(input);
  assert.deepEqual(parsed.getFormFields(), original.getFormFields());
  assert.deepEqual(parsed.getMetadata(), original.getMetadata());
  assert.equal(parsed.getPageCount(), 5);
  assert.equal(Buffer.from(output).includes(Buffer.from("/Encrypt ")), mode === "preserve");
  // The sealed plaintext stage spans eight windows; exclude input and final output.
  const stages = [...stats.values()].filter(entry => entry.size > 8n * 65536n && entry.size !== BigInt(input.length) && entry.size !== BigInt(output.length));
  const stage = stages[0];
  t.diagnostic(JSON.stringify({ mode, total, stage: stage?.calls }));
  if (mode === "preserve") { assert.equal(stages.length, 1); assert.ok(stage); assert.ok(stage.calls < 64, `${stage.calls} private stage metadata checks`); }
});
