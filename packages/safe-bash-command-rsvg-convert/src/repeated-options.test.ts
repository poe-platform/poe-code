import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "./index.js";

const drawing = '<svg width="8" height="8"><rect width="8" height="8" fill="red"/></svg>';
async function run(args: string[], source = drawing, env: Record<string, string> = {}, maxInputBytes = 4096) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/theme.css", new TextEncoder().encode("rect { fill: blue }"));
  await writeFuseFile(fs, "/result", new TextEncoder().encode("original"));
  const stdout: Uint8Array[] = []; let stderr = "";
  const result = await createRsvgConvertCommand({ limits: { maxInputBytes } }).execute({
    command: "rsvg-convert", args: createCommandArguments(args).args, cwd: "/", env, fs,
    signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr, fs };
}

// librsvg 2.54 and 2.58 reject repeated single-value options, even with equal values.
test("rejects repeated width aliases instead of emitting a PNG", async () => {
  const result = await run(["-w", "6", "--width", "6"]);
  expect(result).toMatchObject({ exitCode: 1, stdout: [] });
  expect(result.stderr).toContain("cannot be used multiple times");
});

test.each([
  ["-f", "--format", "png", "pdf"],
  ["-o", "--output", "result", "other"],
  ["-s", "--stylesheet", "theme.css", "other.css"],
  ["-w", "--width", "6", "7"],
  ["-h", "--height", "4", "5"],
  ["--page-width", "--page-width", "12", "14"],
  ["--page-height", "--page-height", "8", "10"],
  ["--left", "--left", "1", "2"],
  ["--top", "--top", "1", "2"],
  ["-b", "--background-color", "white", "blue"],
  ["-i", "--export-id", "box", "other"],
  ["-l", "--accept-language", "en", "fr"],
  ["-d", "--dpi-x", "96", "72"],
  ["-p", "--dpi-y", "96", "72"],
  ["-z", "--zoom", "2", "3"],
  ["-x", "--x-zoom", "2", "3"],
  ["-y", "--y-zoom", "2", "3"],
])("rejects repeated %s / %s before reading input or changing output", async (short, long, value, different) => {
  for (const args of [
    [short, value, long, value],
    [long, value, short, different],
    [short, value, `${long}=${different}`],
    [`${long}=${value}`, `${long}=${value}`],
    [short, value, short, different],
  ]) {
    const result = await run(short === "-o" ? args : ["-o", "result", ...args], drawing, {}, 0);
    expect(result).toMatchObject({ exitCode: 1, stdout: [] });
    expect(result.stderr).toContain("cannot be used multiple times");
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toBe("original");
    await expect(readFuseFile(result.fs, "/other")).rejects.toThrow();
  }
});

test("allows distinct value options and repeated switches", async () => {
  const result = await run(["-w", "6", "--height=4", "-f", "png", "-a", "--keep-aspect-ratio", "--keep-image-data", "--keep-image-data", "--no-keep-image-data"]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.stdout[0]!);
  expect([image.width, image.height]).toEqual([4, 4]);
});
