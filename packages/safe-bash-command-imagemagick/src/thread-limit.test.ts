import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCliSync } from "./index.js";

  // Native ImageMagick 7.1.2-35 Q16-HDRI, complete raw RGBA8 output.
  it.each([
    { name: "single pixel", input: ["-limit", "thread", "1", "xc:#20406080"], expected: "20406080" },
    { name: "morph", input: ["-limit", "thread", "1", "-size", "2x1", "xc:#20406080", "-size", "4x1", "xc:#a0c0e040", "-morph", "1", "-delete", "0,2", "+channel"], expected: "6080a0606080a0606080a060" },
    { name: "higher cap after input", input: ["xc:#20406080", "-limit", "thread", "8"], expected: "20406080" },
    { name: "repeated limits in parentheses", input: ["-limit", "thread", "8", "(", "-limit", "thread", "1", "xc:#20406080", ")"], expected: "20406080" },
    { name: "convert subcommand", input: ["convert", "-limit", "thread", "1", "xc:#20406080"], expected: "20406080" },
    { name: "without limit", input: ["xc:#20406080"], expected: "20406080" }
  ])(`$name (sync)`, async ({ input, expected }) => {

    const files = new Map<string, Uint8Array>();
    const argv = [...input, "-depth", "8", "rgba:-"];

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
  });

  it.each([
    ["-limit"], ["-limit", "thread"], ["-limit", "thread", ""],
    ["-limit", "thread", "0"], ["-limit", "thread", "-1"],
    ["-limit", "thread", "1.5"], ["-limit", "thread", "invalid"],
    ["-limit", "thread", "Infinity"], ["-limit", "unknown", "1"]
  ])(`rejects invalid or unsupported limits without replacing output (sync): %j`, async (...limit) => {

    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["/out.png", original]]);

    const argv = ["xc:#20406080", ...limit, "/out.png"];
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).not.toBe(0);
    expect(files.get("/out.png")).toEqual(original);
  });

it.each([["thread", "8"], ["memory", "unlimited"]])("does not relax host input limits with -limit %s %s", async (resource, value) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(4));
  const argumentValues = createCommandArguments(["-limit", resource, value, "/in", "/out.png"]);
  await expect(createMagickCommand({ limits: { maxInputBytes: 3 } }).execute({
    command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} }
  })).rejects.toThrow("input byte limit");
});
