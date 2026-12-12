import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem, type FuseFileHandle } from "@poe-code/safe-fs";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { createShufCommand } from "./index.js";

for (const args of [["/input"], ["--random-source=/entropy", "/input"], ["-r", "-n2", "/input"], ["/input", "-o", "/input"], ["-n1"]]) {
  test(`large records use bounded transfers and caller-authorized spill storage: ${args.join(" ")}`, async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/spill");
    const input = new Uint8Array(defaultStorageCacheBytes + 16385).fill(120); input[input.length - 1] = 10;
    await writeFuseFile(backing, "/input", input);
    await writeFuseFile(backing, "/entropy", new Uint8Array(64));
    let opens = 0, writes = 0, reads = 0, output = 0;
    const scratch = new Set<FuseFileHandle>();
    const core = backing;
    const fs: FuseFileSystem = new Proxy(core, { get(target, property) {
      if (property === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
        const file = await target.createAnonymous!(...args); opens++; scratch.add(file.fh); return file;
      };
      if (property === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
        if (scratch.has(args[1])) { assert.ok(args[3].length <= 16384); writes++; }
        return target.write!(...args);
      };
      if (property === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
        if (scratch.has(args[1])) { assert.ok(args[3] <= 16384); reads++; }
        return target.read(...args);
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    let stderr = "";
    const result = await createShufCommand().execute({
      command: "shuf", args, fs, cwd: "/", env: { TMPDIR: "/spill" },
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() { for (let offset = 0; offset < input.length; offset += 16384) yield input.subarray(offset, offset + 16384); } },
      stdout: { async write(bytes) { assert.ok(bytes.length <= 65536, `unbounded output chunk: ${bytes.length}`); output += bytes.length; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output, args.includes("-o") ? 0 : input.length * (args.includes("-r") ? 2 : 1));
    assert.deepEqual(await readFuseFile(backing, "/input"), input);
    assert.ok(opens > 0 && reads > 0 && writes > 0, "input never reached the supplied spill backend");
    assert.deepEqual(await readFuseDirectory(backing, "/spill"), []);
  });
}

test("scratch paths never fall back to the host filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  const result = await createShufCommand().execute({
    command: "shuf", args: [], fs: fs, cwd: "/", env: { TMPDIR: "/private/tmp" },
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { for (let offset = 0; offset <= defaultStorageCacheBytes; offset += 16384) yield new Uint8Array(16384).fill(120); } },
    stdout: { async write() { assert.fail("inaccessible backing storage must not produce output"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("No such file or directory"), stderr);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("spilling cannot make a previously missing random-source alias readable", async () => {
  const backing = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(defaultStorageCacheBytes + 16385).fill(120); bytes[bytes.length - 1] = 10;
  await writeFuseFile(backing, "/input", bytes);
  let opened = false, stderr = "";
  const core = backing;
  const fs = new Proxy(core, { get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const file = await target.createAnonymous!(...args); opened = true; return file;
    };
    if (key === "lookup") return (...args: Parameters<FuseFileSystem["lookup"]>) => {
      if (new TextDecoder().decode(args[1]) === "random-alias") assert.ok(opened, "input must precede random-source admission");
      return target.lookup(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await createShufCommand().execute({
    command: "shuf", args: ["/input", "--random-source=/random-alias"], fs, cwd: "/", env: { LC_ALL: "C" },
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() { assert.fail("missing random source must not produce output"); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stderr, "shuf: /random-alias: No such file or directory\n");
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input"]);
});

test("closing an owned random source does not fail registered command cleanup", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/entropy", new Uint8Array(64));
  const cleanups: (() => void | Promise<void>)[] = [];
  let stdout = "";
  const result = await createShufCommand().execute({
    command: "shuf", args: ["--random-source=/entropy", "-i", "1-3"], fs: fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    registerCleanup(cleanup) { cleanups.push(cleanup); },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stdout.trim().split("\n").length, 3);
  for (const cleanup of cleanups) await cleanup();
});
