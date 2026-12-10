import { readFuseDirectory, readFuseFile, readFuseFileStream, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { toByteSource } from "safe-bash-contracts/io";
import { createSsconvertCommand } from "./commands.js";
import type { Codec } from "./codecs/types.js";

it.each(["/out.data", "fd://1", "fd://2"])("streams codec chunks through the injected output %s", async destination => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.data", new Uint8Array());
  const core = fs;
  const write = vi.spyOn(core, "write"),publish=vi.spyOn(core, "publish");
  let sent = 0;
  const buffered = vi.fn(async () => { throw new Error("buffered exporter"); });
  const codec: Codec = { id: "fixture", description: "stream fixture", extensions: ["data"],
    async read() { return { sheets: [{ id: "s", name: "Data", cells: [] }] }; }, write: buffered,
    async *writeStream() { const chunk = new Uint8Array(8192); for (let i = 0; i < 32; i++) { chunk.fill(i); sent++; yield chunk; } }
  };
  const args = createCommandArguments(["-I", "fixture", "-T", "fixture", "/in.data", destination]);
  const cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  let outputBytes = 0;
  const context: CommandContext = { command: "ssconvert", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: core,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write(bytes) {
      await new Promise<void>(resolve => queueMicrotask(resolve));
      expect(bytes.every(byte => byte === sent - 1)).toBe(true); outputBytes += bytes.length;
    } }, stderr: { async write(bytes) {
      if (destination === "fd://2") {
        expect(bytes.every(byte => byte === sent - 1)).toBe(true); outputBytes += bytes.length;
      } else errors.push(new TextDecoder().decode(bytes));
    } }, registerCleanup(cleanup) { cleanups.push(cleanup); } };
  try {
    expect(await createSsconvertCommand({ codecs: [codec] }).execute(context), errors.join("")).toMatchObject({ exitCode: 0 });
    expect(buffered).not.toHaveBeenCalled();
    if (destination.startsWith("/")) {
      expect(publish).toHaveBeenCalledOnce();
      expect(write).toHaveBeenCalled();
      for (const call of write.mock.calls) expect(call[3].length).toBeLessThanOrEqual(8192);
      let total = 0;
      for await (const bytes of readFuseFileStream(fs, destination)) total += bytes.length;
      expect(total).toBe(32 * 8192);
      expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["in.data", "out.data"]);
    } else expect(outputBytes).toBe(32 * 8192);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});

it.each(["write", "cancel", "codec"] as const)("keeps the previous file and removes staging after %s failure", async failure => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("stream failure");
  await writeFuseFile(fs, "/in.data", new Uint8Array());
  await writeFuseFile(fs, "/out.data", Uint8Array.of(99));
  const core=fs,write=core.write!.bind(core);
  vi.spyOn(core,'write').mockImplementation(async(...args)=>{const count=await write(...args);if(failure==='cancel')controller.abort(reason);if(failure==='write')throw reason;return count;});
  let retired = 0;
  const codec: Codec = { id: "fixture", description: "stream fixture", extensions: ["data"],
    async read() { return { sheets: [{ id: "s", name: "Data", cells: [] }] }; },
    async write() { throw new Error("buffered exporter"); },
    async *writeStream() { try { yield Uint8Array.of(1); if (failure === "codec") throw reason; yield Uint8Array.of(2); } finally { retired++; } }
  };
  const args = createCommandArguments(["-I", "fixture", "-T", "fixture", "/in.data", "/out.data"]);
  const cleanups: (() => void | Promise<void>)[] = [];
  const context: CommandContext = { command: "ssconvert", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: core,
    signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, registerCleanup(cleanup) { cleanups.push(cleanup); } };
  await expect(createSsconvertCommand({ codecs: [codec] }).execute(context)).rejects.toBe(reason);
  for (const cleanup of cleanups.reverse()) await Promise.resolve().then(cleanup).catch(() => {});
  expect(await readFuseFile(fs, "/out.data")).toEqual(Uint8Array.of(99));
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["in.data", "out.data"]);
  expect(retired).toBe(1);
});
