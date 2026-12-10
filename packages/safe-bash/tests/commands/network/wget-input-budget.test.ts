import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { networkCommands } from "../../../src/commands/network/index.js";

for (const lines of [1024, 4095, 4096, 4097]) test(`wget bounds Worker URL-list turns for ${lines} blank lines`, async context => {
  const immediate = globalThis.setImmediate;
  const timeout = globalThis.setTimeout;
  let turns = 0;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "setImmediate")!;
  Object.defineProperty(globalThis, "setImmediate", { ...descriptor, value: undefined });
  context.after(() => Object.defineProperty(globalThis, "setImmediate", descriptor));
  context.mock.method(globalThis, "setTimeout", (callback: () => void, delay?: number) => {
    if (delay === 0) { turns++; return immediate(callback); }
    return timeout(callback, delay);
  });
  const fs = createMemoryFuseFileSystem();
  let authorized = 0;
  const shell = new Shell({ fs: fs }).use(networkCommands({
    authorize: () => { authorized++; return false; },
    limits: { maxBufferBytes: 8192, maxUrls: 8, maxInputLines: 4096 },
  }));
  const result = await shell.exec('wget -i -', { stdin: '\n'.repeat(lines) + 'https://example.test/\n' });
  assert.equal(result.exitCode, lines >= 4096 ? 2 : 4, result.stderr);
  assert.equal(authorized, lines >= 4096 ? 0 : 1);
  assert.ok(turns < 32, `scheduled ${turns} Worker turns`);
});

test("wget total deadline bounds a stalled URL-list read before authorization", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/urls", new Uint8Array());
  const core = fs;
  const native = { ...core, async read(...args: Parameters<typeof core.read>) {
    const signal = args[4]!.signal!;
    await new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return new Uint8Array();
  } };
  let authorized = 0;
  const shell = new Shell({ fs: native }).use(networkCommands({
    authorize: () => { authorized++; return false; }, limits: { maxTotalTimeMs: 10 },
  }));
  const result = await shell.exec('wget -i urls');
  assert.equal(result.exitCode, 4, result.stderr);
  assert.match(result.stderr, /timed out/);
  assert.equal(authorized, 0);
});

test("wget charges completed URL-list parsing to the transfer budget", async context => {
  let now = 0;
  context.mock.method(performance, "now", () => now);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/urls", new Uint8Array());
  const core = fs;
  const native = { ...core, async read(...args: Parameters<typeof core.read>) {
    now = 11;
    return args[2] === 0n ? new TextEncoder().encode('https://example.test/') : new Uint8Array();
  } };
  let authorized = 0;
  const shell = new Shell({ fs: native }).use(networkCommands({
    authorize: () => { authorized++; return false; }, limits: { maxTotalTimeMs: 10 },
  }));
  const result = await shell.exec('wget -i urls');
  assert.equal(result.exitCode, 4, result.stderr);
  assert.match(result.stderr, /timed out/);
  assert.equal(authorized, 0);
});
