import { strict as assert } from "node:assert";
import { toByteSource, type ByteSink, type ByteSource, type CommandContext } from "../../../../src/contracts/index.js";
import type { FileSystem, FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFileSystem } from "../../../../src/fs/memory/index.js";
import { createCompressionCommands } from "../../../../src/commands/bytes/compression/index.js";

export const binary = Uint8Array.from({ length: 256 }, (_, index) => index);
export const emptyMember = Buffer.from("1f8b080000000000000303000000000000000000", "hex");
export const helloMember = Buffer.from("1f8b0800000000000003cb48cdc9c9e7020020303a3606000000", "hex");

export async function* chunks(...values: Uint8Array[]): ByteSource { yield* values; }

export async function run(
  command: string, args: readonly string[] = [], stdin: ByteSource = toByteSource(""),
  overrides: Omit<Partial<CommandContext>, "fs"> & { fs?: FileSystem | FuseFileSystem } = {},
) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command, args, stdin, cwd: "/", env: {},
    signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
    ...overrides,
    fs: overrides.fs ? ("getattr" in overrides.fs ? overrides.fs : overrides.fs.fuse!) : createMemoryFileSystem().fuse!,
  };
  const definition = createCompressionCommands().find((entry) => entry.name === command);
  assert.ok(definition);
  const result = await definition.execute(context);
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString(), fs: context.fs };
}

export function wrap(fs: FileSystem | FuseFileSystem, overrides: { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined }): FuseFileSystem {
  const core = "getattr" in fs ? fs : fs.fuse!;
  return new Proxy(core, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
      return Reflect.get(target, property, target);
    },
  });
}

export function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Value>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

export const discard: ByteSink = { async write() {} };
