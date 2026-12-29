import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { expect, test, vi } from "vitest";
import { createSvgoCommand } from "./index.js";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>';
const original = new TextEncoder().encode("original");

async function fixture(args = ["in.svg", "--multipass", "-o", "out.svg"], source = svg) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.svg", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/out.svg", original);
  const controller = new AbortController();
  const sizes: number[] = [];
  let live = 0, peak = 0, denied = Infinity;
  let reason: unknown = new Error("shared memory refused");
  let stdout = "", stderr = "";
  const context = {
    command: "svgo", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: toByteSource(source),
    stdout: { async write(bytes: Uint8Array) {
      expect(live).toBeGreaterThanOrEqual(bytes.byteLength);
      stdout += new TextDecoder().decode(bytes);
    } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes: number) {
      expect(bytes).toBeGreaterThan(0);
      expect(Number.isFinite(bytes)).toBe(true);
      sizes.push(bytes);
      if (sizes.length === denied) throw reason;
      live += bytes; peak = Math.max(peak, live);
      let released = false;
      return () => { expect(released).toBe(false); released = true; live -= bytes; };
    } }
  };
  return { context, controller, sizes, get reason() { return reason; },
    deny(at: number, error: unknown = reason) { denied = at; reason = error; },
    get live() { return live; }, get peak() { return peak; },
    get stdout() { return stdout; }, get stderr() { return stderr; } };
}

test("refuses memory before reading input or replacing the destination", async () => {
  const f = await fixture(); f.deny(1);
  const read = vi.spyOn(f.context.fs, "read");
  await expect(createSvgoCommand().execute(f.context)).rejects.toBe(f.reason);
  expect(read).not.toHaveBeenCalled();
  expect(f.stdout).toBe(""); expect(f.stderr).toBe("");
  expect(f.live).toBe(0);
  expect(await readFuseFile(f.context.fs, "/out.svg")).toEqual(original);
});

test("balances overlapping storage and preserves output on every refused reservation", async () => {
  const control = await fixture();
  expect(await createSvgoCommand().execute(control.context)).toEqual({ exitCode: 0 });
  expect(control.sizes.length).toBeGreaterThan(2);
  expect(control.peak).toBeGreaterThan(svg.length);
  expect(control.live).toBe(0);
  expect(await readFuseFile(control.context.fs, "/out.svg")).not.toEqual(original);
  for (let at = 1; at <= control.sizes.length; at++) {
    const f = await fixture(); f.deny(at);
    await expect(createSvgoCommand().execute(f.context)).rejects.toBe(f.reason);
    expect(f.live).toBe(0);
    expect(await readFuseFile(f.context.fs, "/out.svg")).toEqual(original);
  }
});

test.each([new RangeError("memory range"), new SyntaxError("memory syntax"), undefined])(
  "propagates owner refusal unchanged: %s", async reason => {
    const f = await fixture();
    f.context.memoryBudget.reserve = () => { throw reason; };
    await expect(createSvgoCommand().execute(f.context)).rejects.toBe(reason);
    expect(f.stderr).toBe("");
    expect(await readFuseFile(f.context.fs, "/out.svg")).toEqual(original);
  }
);

test.each([{ args: [] }, { args: ["-s", svg] }, { args: ["--show-plugins"] }])("holds storage until stdout settles: %j", async ({ args }) => {
  const f = await fixture(args);
  expect(await createSvgoCommand().execute(f.context)).toEqual({ exitCode: 0 });
  expect(f.stdout.length).toBeGreaterThan(0);
  expect(f.sizes.length).toBeGreaterThan(0);
  expect(f.live).toBe(0);
});

test.each(["invalid", "cancel", "sink", "input-limit", "output-limit"])("retires storage after %s failure", async mode => {
  const f = await fixture([], mode === "invalid" ? "<svg><bad>" : svg);
  if (mode === "cancel") registerYieldCheckpoint(f.controller.signal, () => f.controller.abort(f.reason));
  if (mode === "sink") f.context.stdout.write = async () => { throw f.reason; };
  const result = createSvgoCommand({ limits: {
    ...(mode === "input-limit" && { maxInputBytes: 10 }),
    ...(mode === "output-limit" && { maxOutputBytes: 10 })
  } }).execute(f.context);
  if (mode === "cancel" || mode === "sink") await expect(result).rejects.toBe(f.reason);
  else expect(await result).toEqual({ exitCode: 1 });
  expect(f.sizes.length).toBeGreaterThan(0);
  expect(f.live).toBe(0);
});


test("reuses the working allowance between batch files", async () => {
  // Both runs publish intermediate files while guest memory is still retained.
  const pair = await fixture(["in.svg", "in.svg", "--multipass", "-o", "out.svg", "out.svg"]);
  expect(await createSvgoCommand().execute(pair.context)).toEqual({ exitCode: 0 });
  const batch = await fixture(["in.svg", "in.svg", "in.svg", "in.svg", "--multipass", "-o", "out.svg", "out.svg", "out.svg", "out.svg"]);
  expect(await createSvgoCommand().execute(batch.context)).toEqual({ exitCode: 0 });
  expect(batch.peak).toBeLessThanOrEqual(pair.peak + 128);
  expect(batch.live).toBe(0);
});

test("decodes fragmented UTF-8 without retaining caller-owned chunks", async () => {
  const f = await fixture([]);
  const bytes = new TextEncoder().encode('<svg><text>é🙂</text></svg>');
  f.context.stdin = (async function* () {
    for (const byte of bytes) yield Uint8Array.of(byte);
  })();
  expect(await createSvgoCommand().execute(f.context)).toEqual({ exitCode: 0 });
  expect(f.stdout).toContain("é🙂");
  expect(f.live).toBe(0);
});

test("retires guest and transport storage when a pending sink is cancelled", async () => {
  const f = await fixture([]);
  f.context.stdout.write = async () => {
    expect(f.live).toBeGreaterThan(svg.length);
    f.controller.abort(f.reason);
    throw f.reason;
  };
  await expect(createSvgoCommand().execute(f.context)).rejects.toBe(f.reason);
  expect(f.live).toBe(0);
});

test.each([new RangeError("guest memory refused"), undefined])(
  "an explicit owner memory budget refuses guest growth before destination publication: %s", async reason => {
    const f = await fixture();
    await writeFuseFile(f.context.fs, "/svgo.config.mjs", new TextEncoder().encode(
      'export default { plugins: [{name: "heap", fn() { globalThis.retained = new Uint8Array(72 * 1024 * 1024); }}] };'
    ));
    const reserve = f.context.memoryBudget.reserve;
    let refused = false;
    f.context.memoryBudget.reserve = bytes => {
      if (f.live + bytes > 64 * 1024 * 1024) { refused = true; throw reason; }
      return reserve(bytes);
    };
    await expect(createSvgoCommand().execute(f.context)).rejects.toBe(reason);
    expect(refused).toBe(true);
    expect(f.stdout).toBe("");
    expect(f.stderr).toBe("");
    expect(f.live).toBe(0);
    expect(await readFuseFile(f.context.fs, "/out.svg")).toEqual(original);
  }
);
