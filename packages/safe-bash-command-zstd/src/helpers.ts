import { strict as assert } from "node:assert";
import {
  toByteSource, type ByteSource, type CommandContext,
} from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createZstdCommands } from "./index.js";

export async function* chunks(...values: Uint8Array[]): ByteSource { yield* values; }

export async function run(
  command: string, args: readonly string[] = [], stdin: ByteSource = toByteSource(""),
  overrides: Partial<CommandContext> = {},
) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command, args, stdin, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
    ...overrides,
  };
  const definition = createZstdCommands().find((entry) => entry.name === command);
  assert.ok(definition);
  const result = await definition.execute(context);
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString(), fs: context.fs };
}
