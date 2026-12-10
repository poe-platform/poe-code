import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSearchCommands, type SearchOptions } from "../../../src/commands/search/index.js";
import { createNodeRegexProvider } from "../../../src/node.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import type { CommandContext } from "../../../src/contracts/index.js";

export const discovered = "match.txt:needle\n";

export async function inputFileSystem(): Promise<ReturnType<typeof createMemoryFuseFileSystem>> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/match.txt", Buffer.from("needle\n"));
  await writeFuseFile(fs, "/work/empty", new Uint8Array());
  await writeFuseFile(fs, "/work/.patterns", Buffer.from("needle\n"));
  return fs;
}

export async function searchInput(fs: ReturnType<typeof createMemoryFuseFileSystem>, input: Pick<CommandContext, "stdin" | "stdinIsDefault">, args: readonly string[] = ["needle"], options: SearchOptions = {}) {
  const output: Buffer[] = []; const errors: Buffer[] = [];
  const context: CommandContext = {
    command: "rg", args, cwd: "/work", env: {}, fs: fs, signal: new AbortController().signal, ...input,
    stdout: { async write(chunk) { output.push(Buffer.from(chunk)); } },
    stderr: { async write(chunk) { errors.push(Buffer.from(chunk)); } },
  };
  const result = await createSearchCommands({ regexExecutor: createNodeRegexProvider(), ...options })[0]!.execute(context);
  return { code: result.exitCode, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() };
}
