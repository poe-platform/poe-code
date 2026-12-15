import assert from "node:assert/strict";
import { expect, it, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { PdfDocument, decodePng } from "../packages/pdf-ast/src/index.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
const commandUrl = new URL("../packages/safe-bash-command-pdftoppm/src/index.ts", import.meta.url);
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
const dependency = findPackageJSON("@poe-code/pdf-ast", commandUrl)!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftoppmCommand, runPdftoppmCli } = await import("../packages/safe-bash-command-pdftoppm/src/index.js");

it.each(["small", "thin", "quota", "cancel"])("retains subpixel fills and releases resources: %s", async mode => {
  const thin = mode === "thin";
  const document = PdfDocument.create(), page = document.addPage(thin ? [14400, 10] : [128, 128]);
  page.setRawContentStream(thin ? "1 0 0 rg 0 0 7200 10 re f" : "1 0 0 rg 10 10 64 .08 re f");
  const input = document.save(), sentinel = new TextEncoder().encode("KEEP");
  const args = ["-png", "-singlefile", ...(thin ? ["-scale-to", "128"] : ["-r", "72"]), "/input.pdf", "/out"];
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input);
  await writeFuseFile(fs, "/out.png", sentinel);
  const controller = new AbortController(), reason = new Error("cancel subpixel render");
  let live = 0, peak = 0;
  const memoryBudget = { reserve(bytes: number) {
    if (mode === "quota" || live + bytes > 16 * 1024 * 1024) throw new Error("memory quota");
    live += bytes; peak = Math.max(peak, live);
    if (mode === "cancel") controller.abort(reason);
    return () => { live -= bytes; assert.ok(live >= 0); };
  } };
  const carrier = createCommandArguments(args);
  const work = createPdftoppmCommand().execute({
    command: "pdftoppm", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    signal: controller.signal, memoryBudget, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  });
  if (mode === "quota") await assert.rejects(async () => await work, /memory quota/);
  else if (mode === "cancel") await assert.rejects(async () => await work, error => error === reason);
  else {
    expect((await work).exitCode).toBe(0);
    const retained = decodePng(await readFuseFile(fs, "/out.png"));
    expect([retained.width, retained.height]).toEqual([128, thin ? 1 : 128]);
    const expected = new Uint8Array(retained.data.length).fill(255);
    for (let x = thin ? 0 : 10; x < (thin ? 64 : 74); x++) {
      const offset = ((thin ? 0 : 118) * 128 + x) * 4;
      expected[offset + 1] = expected[offset + 2] = 0;
    }
    assert.deepEqual(retained.data, expected);
    const files = new Map([["/input.pdf", input]]);
    expect((await runPdftoppmCli(args, files)).exitCode).toBe(0);
    assert.deepEqual(decodePng(files.get("/out.png")!).data, expected);
    assert.ok(peak > 0);
  }
  if (mode === "quota" || mode === "cancel") assert.deepEqual(await readFuseFile(fs, "/out.png"), sentinel);
  expect(live).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
});
