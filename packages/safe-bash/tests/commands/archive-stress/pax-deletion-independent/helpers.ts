import assert from "node:assert/strict";
import { createTarCommand } from "../../../../src/commands/archive/index.js";
import type { ArchiveCommandsOptions } from "../../../../src/commands/archive/index.js";
import { createMemoryFileSystem } from "../../../../src/fs/memory/index.js";
import type { ByteSource, InternalErrorHandler } from "../../../../src/contracts/index.js";
import type { FileSystem } from "@poe-code/safe-fs/runtime-core";
export { archive, checksum, fileData, member, record } from "../pax-independent/fixtures.js";

export const normalAtime = 1_555_000_000_123;
export const normalMtime = 1_555_000_000_456;
export const globalTime = 1_700_200_000_125;
export const localTime = 1_700_300_000_500;

export async function backend() {
  const fs: FileSystem = createMemoryFileSystem();
  await fs.mkdir("/out");
  await fs.mkdir("/outside");
  await fs.writeFile("/outside/sentinel", Buffer.from("outside unchanged"));
  const observe = fs.stat.bind(fs);
  const native = fs.fuse!, publish = native.publish!;
  const state: {
    publications: number;
    times: { path: string; atime: number; mtime: number }[];
    finalizations: number;
    finishError?: Error;
    abortOnFinish?: { controller: AbortController; reason: Error };
  } = { publications: 0, times: [], finalizations: 0 };
  native.publish = async (parent, name, source, options) => {
    const finalized = (async function* () {
      for await (const bytes of source) yield bytes;
      state.finalizations++;
      if (state.finishError) throw state.finishError;
      if (state.abortOnFinish) {
        state.abortOnFinish.controller.abort(state.abortOnFinish.reason);
        throw state.abortOnFinish.reason;
      }
    })();
    const entry = await publish(parent, name, finalized, { atimeNs: BigInt(normalAtime) * 1_000_000n, mtimeNs: BigInt(normalMtime) * 1_000_000n, ...options });
    state.publications++;
    if (options.atimeNs !== undefined || options.mtimeNs !== undefined)
      state.times.push({ path: `${new TextDecoder().decode((await native.getpath!(parent)).bytes())}/${new TextDecoder().decode(name)}`, atime: Number(entry.attr.atimeNs! / 1_000_000n), mtime: Number(entry.attr.mtimeNs! / 1_000_000n) });
    return entry;
  };
  return { fs, state, observe };
}

export function source(bytes: Uint8Array): ByteSource {
  return { async *[Symbol.asyncIterator]() {
    for (let offset = 0; offset < bytes.length; offset += 257) yield bytes.subarray(offset, offset + 257);
  } };
}

export async function run(fs: FileSystem, input: Uint8Array | ByteSource, args: readonly string[] = ["-xf", "-", "-C", "/out"], options: ArchiveCommandsOptions = {}, signal = AbortSignal.timeout(4000), onInternalError?: InternalErrorHandler) {
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let total = 0;
  const sink = (chunks: Buffer[]) => ({ async write(bytes: Uint8Array) {
    total += bytes.length;
    assert.ok(total <= 65536, "independent output limit");
    chunks.push(Buffer.from(bytes));
  } });
  const result = await createTarCommand(options).execute({ command: "tar", args, fs: fs.fuse!, cwd: "/", env: {}, signal, onInternalError,
    stdin: input instanceof Uint8Array ? source(input) : input, stdout: sink(stdout), stderr: sink(stderr) });
  return { ...result, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") };
}

export function success(result: { exitCode: number; stderr: string }): void {
  assert.equal(result.exitCode, 0, result.stderr);
}

export async function unchangedOutside(fs: FileSystem): Promise<void> {
  assert.deepEqual((await fs.readdir("/outside")).map(entry => entry.name), ["sentinel"]);
  assert.equal(Buffer.from(await fs.readFile("/outside/sentinel")).toString(), "outside unchanged");
}
