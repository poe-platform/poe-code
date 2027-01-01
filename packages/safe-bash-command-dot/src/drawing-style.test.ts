import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test, vi } from "vitest";
import { createDotCommand, type DotCommandsOptions } from "./index.js";

async function run(options: DotCommandsOptions = {}, source = "digraph { a -> b }") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out.svg", new TextEncoder().encode("existing output"));
  let stderr = "";
  const result = await createDotCommand(options).execute({
    command: "dot", args: createCommandArguments(["-Tsvg", "-o", "/out.svg"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stderr, output: new TextDecoder().decode(await readFuseFile(fs, "/out.svg")) };
}

test("host drawing styles apply once and respect aggregate UTF-8 output limits", async () => {
  const original = await run();
  const styleSvg = vi.fn((svg: string) => svg + "<!-- é🦋 -->");
  const drawingStyle = Object.freeze({ styleSvg });
  const styled = original.output + "<!-- é🦋 -->";
  const source = "digraph { a -> b } digraph { a -> b }";
  const bytes = new TextEncoder().encode(styled).length * 2;
  expect(await run({ drawingStyle, limits: { maxOutputBytes: bytes } }, source))
    .toEqual({ exitCode: 0, stderr: "", output: styled + styled });
  expect(styleSvg).toHaveBeenCalledTimes(2);
  expect(styleSvg).toHaveBeenNthCalledWith(1, original.output);
  expect(await run({ drawingStyle, limits: { maxOutputBytes: bytes - 1 } }, source))
    .toEqual({ exitCode: 1, stderr: "dot: output byte limit exceeded\n", output: "existing output" });
});
