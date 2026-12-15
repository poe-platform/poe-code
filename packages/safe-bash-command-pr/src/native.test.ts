import { mkdirFusePath, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createPrCommand } from "./index.js";
import { files, nativeCases } from "./fixtures.js";

for (const maxBufferedBytes of [Infinity, 8 * 1024 * 1024]) for (const fixture of nativeCases) test(`${fixture.name}, buffer ${maxBufferedBytes}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const [name, hex] of Object.entries(files)) {
    await writeFuseFile(fs, `/work/${name}`, Buffer.from(hex, "hex"));
    await setattrFusePath(fs, `/work/${name}`, {atimeNs: BigInt(946684800000) * 1000000n, mtimeNs: BigInt(946684800000) * 1000000n});
  }
  const carrier = createCommandArguments(fixture.args);
  const stdout: number[] = [], stderr: number[] = [];
  const status = await createPrCommand({ clock: () => 946684800000, limits: { maxBufferedBytes } }).execute({
    command: "pr", args: carrier.args, argumentValues: carrier, fs: fs, cwd: "/work",
    env: { LC_ALL: "C", TZ: "UTC" }, signal: new AbortController().signal,
    stdin: toByteSource(Buffer.from(fixture.inputHex ?? "", "hex")),
    stdout: { async write(chunk) { stdout.push(...chunk); } },
    stderr: { async write(chunk) { stderr.push(...chunk); } },
  });
  const result = { stdoutBytes: Uint8Array.from(stdout), stderr: Buffer.from(stderr).toString(), exitCode: status.exitCode };
  assert.deepEqual({ stdoutHex: Buffer.from(result.stdoutBytes).toString("hex"), stderr: result.stderr, status: result.exitCode }, {
    stdoutHex: fixture.stdoutHex, stderr: fixture.stderr, status: fixture.status,
  });
});
