import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { expect, test, vi } from "vitest";
import { inputReader, output, settings } from "./index.js";

function context(): CommandContext {
  return {
    command: "svgo", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { write: vi.fn() }, stderr: { write: vi.fn() }
  };
}

test("checks the owner while collecting chunks and preserves its refusal", async () => {
  const ctx = context();
  const reason = new RangeError("owner refused input");
  let supplied = 0, checked = 0;
  const stdin = (async function* () {
    for (const chunk of ["<svg>", "<g/>", "</svg>"]) {
      supplied++;
      yield new TextEncoder().encode(chunk);
    }
  })();
  await expect(inputReader({ ...ctx, stdin, checkBudget() {
    checked++;
    if (supplied === 2) throw reason;
  } }, settings({}))()).rejects.toBe(reason);
  expect(checked).toBeGreaterThan(1);
  expect(supplied).toBe(2);
});

test.each(["-", "out.svg"])("checks the owner before publishing to %s", async path => {
  const ctx = context();
  await writeFuseFile(ctx.fs, "/out.svg", new TextEncoder().encode("original"));
  const reason = new Error("owner refused output");
  await expect(output({ ...ctx, checkBudget() { throw reason; } }, new TextEncoder().encode("<svg/>"), path, settings({}))).rejects.toBe(reason);
  expect(ctx.stdout.write).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(ctx.fs, "/out.svg"))).toBe("original");
});


test("decodes split UTF-8 and checks within oversized source chunks", async () => {
  const ctx = context();
  const checkBudget = vi.fn();
  const bytes = new TextEncoder().encode("é" + "x".repeat(131072));
  const stdin = (async function* () { yield bytes.subarray(0, 1); yield bytes.subarray(1); })();
  expect(await inputReader({ ...ctx, stdin, checkBudget }, settings({}))()).toBe("é" + "x".repeat(131072));
  expect(checkBudget.mock.calls.length).toBeGreaterThan(5);
});

test("rejects truncated UTF-8 after the final chunk", async () => {
  const ctx = context();
  const stdin = (async function* () { yield new Uint8Array([0xc3]); })();
  await expect(inputReader({ ...ctx, stdin }, settings({}))()).rejects.toThrow("input is not valid UTF-8");
});
