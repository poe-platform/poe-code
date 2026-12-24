import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import {
  inputReader,
  layoutCommand,
  parseDot,
  renderGraph,
  settings,
  UsageError
} from "./index.js";

const source = 'digraph { a [label="café"]; a -> b }';

// The package's portable profile accepts dot, neato and circo, including non-layout outputs.
test.each(["svg", "canon", "dot_json"])(
  "%s rejects unknown public renderer layouts",
  async (format) => {
    for (const input of [source, parseDot(source)]) {
      await expect(renderGraph(input, format, "bogus", {}, settings({}))).rejects.toThrow(
        new UsageError("unsupported layout: bogus (choose dot, neato, circo or osage)")
      );
    }
  }
);

test.each(["dot", "neato"])("%s still renders Unicode labels", async (layout) => {
  const bytes = await renderGraph(source, "svg", layout, {}, settings({}));
  const svg = new TextDecoder().decode(bytes);
  expect(svg).toContain("<svg");
  expect(svg).toContain("café");
});

async function context(args: string[], bytes: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.gv", bytes);
  await writeFuseFile(fs, "/out.svg", new TextEncoder().encode("existing output"));
  let stdout = "",
    stderr = "";
  return {
    command: "dot",
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(bytes),
    stdout: {
      async write(chunk: Uint8Array) {
        stdout += new TextDecoder().decode(chunk);
      }
    },
    stderr: {
      async write(chunk: Uint8Array) {
        stderr += new TextDecoder().decode(chunk);
      }
    },
    result: () => ({ stdout, stderr })
  };
}

test.each(["-", "input.gv"])(
  "malformed UTF-8 in %s reports an error without writing output",
  async (file) => {
    for (const bytes of [new Uint8Array([0xff]), new Uint8Array([0xc3])]) {
      const ctx = await context(["-Tsvg", file, "-o", "out.svg"], bytes);
      expect(await layoutCommand("dot", {}).execute(ctx)).toEqual({ exitCode: 1 });
      expect(ctx.result()).toEqual({ stdout: "", stderr: "dot: input is not valid UTF-8\n" });
      expect(new TextDecoder().decode(await readFuseFile(ctx.fs, "/out.svg"))).toBe(
        "existing output"
      );
    }
  }
);

test("malformed UTF-8 respects quiet diagnostics", async () => {
  const ctx = await context(["-q2", "-Tsvg"], new Uint8Array([0xff]));
  expect(await layoutCommand("dot", {}).execute(ctx)).toEqual({ exitCode: 1 });
  expect(ctx.result()).toEqual({ stdout: "", stderr: "" });
});

test("command accepts valid UTF-8 split across input chunks", async () => {
  const ctx = await context(["-Tsvg"], new TextEncoder().encode(source));
  ctx.stdin = (async function* () {
    for (const byte of new TextEncoder().encode(source)) yield new Uint8Array([byte]);
  })();
  expect(await layoutCommand("dot", {}).execute(ctx)).toEqual({ exitCode: 0 });
  expect(ctx.result().stderr).toBe("");
  expect(ctx.result().stdout).toContain("café");
});

test("input stream TypeErrors still propagate unchanged", async () => {
  const ctx = await context([], new Uint8Array());
  const reason = new TypeError("stream failed");
  ctx.stdin = {
    [Symbol.asyncIterator]() {
      throw reason;
    }
  };
  await expect(inputReader(ctx, settings({}))()).rejects.toBe(reason);
});
