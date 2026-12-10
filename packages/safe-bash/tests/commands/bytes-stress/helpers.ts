import { mkdirFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { dirname, join, resolve, sep } from "node:path";
import { toByteSource, type ByteSource, type CommandContext } from "../../../src/contracts/index.js";

import { createByteCommands } from "../../../src/commands/bytes/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";

export interface Fixture {
  readonly files?: Readonly<Record<string, string | Uint8Array>>;
  readonly directories?: readonly string[];
  readonly links?: Readonly<Record<string, string>>;
}

function safe(root: string, name: string): string {
  assert(name && !name.startsWith("/") && !name.includes("\0"));
  const path = resolve(root, name);
  assert(path.startsWith(root + sep), `unsafe native fixture path '${name}'`);
  return path;
}

export async function memory(fixture: Fixture = {}): Promise<ReturnType<typeof createMemoryFuseFileSystem>> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const directory of fixture.directories ?? []) await mkdirFusePath(fs, safe("/work", directory), { recursive: true });
  for (const [name, data] of Object.entries(fixture.files ?? {})) {
    const path = safe("/work", name);
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await writeFuseFile(fs, path, Buffer.from(data));
  }
  for (const [name, target] of Object.entries(fixture.links ?? {})) {
    const path = safe("/work", name); safe("/work", join(dirname(name), target));
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await symlinkFusePath(fs, target, path);
  }
  return fs;
}

export async function run(name: string, args: readonly string[] = [], stdin: string | Uint8Array | ByteSource = "", fixture: Fixture = {}, overrides: Omit<Partial<CommandContext>, "fs"> & { fs?: FuseFileSystem } = {}) {
  const fs = await memory(fixture);
  const stdout: Buffer[] = []; const stderr: Buffer[] = [];
  const definition = createByteCommands().find(command => command.name === name);
  assert(definition, `missing byte command ${name}`);
  const result = await definition.execute({
    command: name, args, cwd: "/work", env: { LC_ALL: "C", LANG: "C" },
    stdin: typeof stdin === "string" || stdin instanceof Uint8Array ? toByteSource(stdin) : stdin,
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
    ...overrides,
    fs: overrides.fs ? (overrides.fs) : fs,
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), fs };
}

export async function* chunks(bytes: Uint8Array, size: number): ByteSource {
  for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
}

export function wrap(fs: FuseFileSystem, overrides: { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined }): FuseFileSystem {
  const core = fs;
  return new Proxy(core, { get(target, property) {
    if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
    return Reflect.get(target, property, target);
  } });
}

export function bytes(length: number): Buffer {
  let state = 0x12345678;
  return Buffer.from(Uint8Array.from({ length }, () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state & 255; }));
}
