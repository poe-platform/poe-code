import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { expect, test } from "vitest";
import { createRsvgConvertCommand } from "./index.js";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>';
const original = new TextEncoder().encode("original");

async function fixture(source = svg, args = ["in.svg", "-o", "out.png"]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.svg", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/style.css", new TextEncoder().encode("rect { fill: blue }"));
  await writeFuseFile(fs, "/out.png", original);
  const controller = new AbortController();
  let stderr = "";
  const chunks: Uint8Array[] = [];
  const sizes: number[] = [];
  let live = 0, peak = 0, deny = Infinity;
  const reason = new Error("shared SVG memory refused");
  const context = { command: "rsvg-convert", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal: controller.signal, stdin: toByteSource(source),
    stdout: { async write(bytes: Uint8Array) { expect(live).toBeGreaterThan(bytes.byteLength); chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes: number) {
      expect(bytes).toBeGreaterThan(0);
      sizes.push(bytes);
      if (sizes.length === deny) throw reason;
      live += bytes; peak = Math.max(peak, live);
      let released = false;
      return () => { expect(released).toBe(false); released = true; live -= bytes; };
    } },
  };
  return { context, controller, reason, sizes, chunks, deny(at: number) { deny = at; },
    get live() { return live; }, get peak() { return peak; }, get stderr() { return stderr; } };
}

test("refuses shared memory before reading SVG or replacing the destination", async () => {
  const f = await fixture(); f.deny(1);
  let reads = 0;
  const read = f.context.fs.read.bind(f.context.fs);
  f.context.fs.read = async (...args) => { reads++; return read(...args); };
  await expect(createRsvgConvertCommand().execute(f.context)).rejects.toBe(f.reason);
  expect(reads).toBe(0);
  expect(f.live).toBe(0);
  expect(await readFuseFile(f.context.fs, "/out.png")).toEqual(original);
});

test.each(["file", "stdin", "stylesheet", "pages", "artwork"])("balances %s storage and refuses every allocation without replacing output", async mode => {
  const source = mode === "artwork" ? svg.replace('<rect ', '<rect opacity="0.5" ') : svg;
  const args = mode === "stdin" ? ["-o", "out.png"] : mode === "stylesheet" ? ["in.svg", "-s", "style.css", "-o", "out.png"]
    : mode === "pages" ? ["in.svg", "in.svg", "-f", "pdf", "-o", "out.png"] : ["in.svg", "-o", "out.png"];
  const control = await fixture(source, args);
  expect(await createRsvgConvertCommand().execute(control.context)).toEqual({ exitCode: 0 });
  expect(control.sizes.length).toBeGreaterThan(1);
  expect(control.live).toBe(0);
  expect(control.peak).toBeGreaterThan(32 * 32 * 4);
  const expected = await readFuseFile(control.context.fs, "/out.png");
  expect(expected).not.toEqual(original);
  for (let at = 1; at <= control.sizes.length; at++) {
    const f = await fixture(source, args); f.deny(at);
    await expect(createRsvgConvertCommand().execute(f.context)).rejects.toBe(f.reason);
    expect(f.live).toBe(0);
    expect(await readFuseFile(f.context.fs, "/out.png")).toEqual(original);
  }
});

test.each(["invalid", "cancel", "sink"])("retires reservations after %s failure", async mode => {
  const f = await fixture(mode === "invalid" ? "<svg><bad>" : svg, ["-o", "-"]);
  if (mode === "cancel") registerYieldCheckpoint(f.controller.signal, () => f.controller.abort(f.reason));
  if (mode === "sink") f.context.stdout.write = async () => { throw f.reason; };
  const result = createRsvgConvertCommand().execute(f.context);
  if (mode === "cancel") await expect(result).rejects.toBe(f.reason);
  else expect(await result).toEqual({ exitCode: 1 });
  expect(f.sizes.length).toBeGreaterThan(0);
  expect(f.live).toBe(0);
});

test("holds output memory until stdout finishes", async () => {
  const f = await fixture(svg, []);
  expect(await createRsvgConvertCommand().execute(f.context)).toEqual({ exitCode: 0 });
  expect(f.chunks).toHaveLength(1);
  expect(f.live).toBe(0);
});

test("cancellation during renderer admission releases earlier storage and preserves output", async () => {
  const f = await fixture();
  const reserve = f.context.memoryBudget.reserve;
  f.context.memoryBudget.reserve = bytes => {
    const release = reserve(bytes);
    if (bytes > 32 * 32 * 4 && f.sizes.length > 3) f.controller.abort(f.reason);
    return release;
  };
  await expect(createRsvgConvertCommand().execute(f.context)).rejects.toBe(f.reason);
  expect(f.live).toBe(0);
  expect(await readFuseFile(f.context.fs, "/out.png")).toEqual(original);
});

test("preserves an undefined admission refusal without writing diagnostics", async () => {
  const f = await fixture();
  f.context.memoryBudget.reserve = () => { throw undefined; };
  await expect(createRsvgConvertCommand().execute(f.context)).rejects.toBeUndefined();
  expect(f.stderr).toBe("");
  expect(await readFuseFile(f.context.fs, "/out.png")).toEqual(original);
});

test("decodes split UTF-8 stdin while retaining a sibling's reservation", async () => {
  const source = svg.replace("<rect", "<title>é😀</title><rect");
  const f = await fixture(source, []);
  const releaseSibling = f.context.memoryBudget.reserve(37);
  f.context.stdin = (async function* () {
    for (const byte of new TextEncoder().encode(source)) yield Uint8Array.of(byte);
  })();
  expect(await createRsvgConvertCommand().execute(f.context)).toEqual({ exitCode: 0 });
  expect(f.live).toBe(37);
  releaseSibling();
  expect(f.live).toBe(0);
  const control = await fixture(source, []);
  expect(await createRsvgConvertCommand().execute(control.context)).toEqual({ exitCode: 0 });
  expect(f.chunks).toEqual(control.chunks);
});
