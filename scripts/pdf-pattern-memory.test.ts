import { readFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfMemoryBudget, decodePng } from "../packages/pdf-ast/src/index.js";

// Exercise the producer source through the command before its published pin advances.
const commandUrl = new URL("../packages/safe-bash-command-pdftoppm/src/index.ts", import.meta.url);
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
const dependency = findPackageJSON("@poe-code/pdf-ast", commandUrl)!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftoppmCommand, runPdftoppmCli } = await import("../packages/safe-bash-command-pdftoppm/src/index.js");

async function render(size: number, maximum: number, finish: "success" | "limit" | "cancel" = "success") {
  const input = await readFile(new URL(`../packages/pdf-ast/src/fixtures/pattern-memory/minimal-pattern-${size}.pdf`, import.meta.url));
  const fs = createMemoryFuseFileSystem(), budget = new PdfMemoryBudget(maximum);
  const controller = new AbortController(), reason = new Error("cancel pattern cursor");
  const reserve = budget.reserve.bind(budget);
  let peak = 0, cursors = 0, liveCursors = 0, peakCursors = 0;
  vi.spyOn(budget, "reserve").mockImplementation(bytes => {
    const release = reserve(bytes);
    peak = Math.max(peak, budget.liveBytes);
    if (bytes !== 65536 * 5) return release;
    peakCursors = Math.max(peakCursors, ++liveCursors);
    if (++cursors === 3 && finish === "cancel") controller.abort(reason);
    return () => { liveCursors--; release(); };
  });
  const args = ["-singlefile", "-scale-to", String(size), "-png", "input.pdf", "out"];
  const carrier = createCommandArguments(args);
  try {
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, "/out.png", new TextEncoder().encode("KEEP"));
    const work = createPdftoppmCommand().execute({
      command: "pdftoppm", args: carrier.args, argumentValues: carrier,
      fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: controller.signal, memoryBudget: budget,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    });
    if (finish === "cancel") await expect(work).rejects.toBe(reason);
    else if (finish === "limit") await expect(work).rejects.toMatchObject({ code: "E_LIMIT" });
    else expect((await work).exitCode).toBe(0);
    expect(budget.liveBytes).toBe(0);
    expect(liveCursors).toBe(0);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    const output = await readFuseFile(fs, "/out.png");
    if (finish !== "success") expect(new TextDecoder().decode(output)).toBe("KEEP");
    return { output, input, args, peak, cursors, peakCursors };
  } finally {
    await fs.destroy();
    expect(budget.liveBytes).toBe(0);
  }
}

test("sequential pattern cursors fit a bounded caller allowance and match recorded Poppler pixels", async () => {
  const small = await render(80, 32 * 1024 * 1024);
  const large = await render(400, 32 * 1024 * 1024);
  expect(small.cursors).toBeGreaterThanOrEqual(80);
  expect(large.cursors).toBeGreaterThanOrEqual(1900);
  expect([small.peakCursors, large.peakCursors]).toEqual([2, 2]);
  // The document arena still retains parsed resources; only cursor scratch is transient.
  expect(small.peak).toBeLessThan(8 * 1024 * 1024);
  expect(large.peak).toBeLessThan(32 * 1024 * 1024);
  const expected = decodePng(await readFile(new URL("../packages/pdf-ast/src/fixtures/pattern-memory/minimal-400-native.png", import.meta.url)));
  const actual = decodePng(large.output);
  expect([actual.width, actual.height]).toEqual([400, 380]);
  expect(Buffer.from(actual.data).equals(expected.data)).toBe(true);
  const files = new Map([["input.pdf", large.input]]);
  expect((await runPdftoppmCli(large.args, files)).exitCode).toBe(0);
  expect(Buffer.from(decodePng(files.get("out.png")!).data).equals(expected.data)).toBe(true);
});

test("pattern admission failure preserves the destination and releases reservations", async () => {
  const result = await render(400, 5 * 1024 * 1024, "limit");
  expect(result.cursors).toBeGreaterThan(0);
});

test("cancellation inside a nested pattern cursor preserves the destination and releases reservations", async () => {
  await render(400, 32 * 1024 * 1024, "cancel");
});
