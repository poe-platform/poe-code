import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "./index.js";

const source = '<svg width="4" height="3"><rect width="2" height="2" fill="blue" opacity="1"/></svg>';

async function run(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/existing.png", new TextEncoder().encode("original"));
  const stdout: Uint8Array[] = []; let stderr = "";
  const result = await createRsvgConvertCommand().execute({
    command: "rsvg-convert", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr, fs };
}

test("reports one invalid-background diagnostic without publishing stdout or files", async () => {
  for (const output of [[], ["-o", "/new.png"], ["-o", "/existing.png"]]) {
    const result = await run(["-b", "invalid", ...output]);
    expect(result).toMatchObject({ exitCode: 1, stdout: [], stderr: "rsvg-convert: Invalid SVG background color\n" });
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/existing.png"))).toBe("original");
    await expect(readFuseFile(result.fs, "/new.png")).rejects.toThrow();
  }
});

test("accepts the explicit None background through the long option", async () => {
  const result = await run(["--background-color=None"]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(Buffer.concat(result.stdout));
  expect([image.width, image.height]).toEqual([4, 3]);
  expect([...image.data.slice(0, 4)]).toEqual([0, 0, 255, 255]);
  expect([...image.data.slice(-4)]).toEqual([0, 0, 0, 0]);
});
