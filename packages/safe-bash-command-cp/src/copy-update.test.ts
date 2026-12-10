import { mkdirFusePath, writeFuseFile, setattrFusePath, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/a", new TextEncoder().encode("x\n"));
  await writeFuseFile(fs, "/work/b", new TextEncoder().encode("y\n"));
  await setattrFusePath(fs, "/work/a", { atimeNs: BigInt(2000) * 1000000n, mtimeNs: BigInt(2000) * 1000000n });
  await setattrFusePath(fs, "/work/b", { atimeNs: BigInt(1000) * 1000000n, mtimeNs: BigInt(1000) * 1000000n });
  return fs;
}

async function run(fs: Awaited<ReturnType<typeof fixture>>, args: string[]) {
  let stderr = "";
  const result = await createCpCommand().execute({
    command: "cp", args, fs: fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, stderr };
}

for (const mode of ["none", "older", "all"]) {
  for (const targetTime of [1000, 2000, 3000]) {
    test(`cp --update=${mode} with target mtime ${targetTime}`, async () => {
      const fs = await fixture();
      await setattrFusePath(fs, "/work/b", { atimeNs: BigInt(targetTime) * 1000000n, mtimeNs: BigInt(targetTime) * 1000000n });
      const result = await run(fs, [`--update=${mode}`, "a", "b"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const copied = mode === "all" || mode === "older" && targetTime < 2000;
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/b")), copied ? "x\n" : "y\n");
    });
  }
  test(`cp --update=${mode} creates missing destinations`, async () => {
    const fs = await fixture();
    const result = await run(fs, [`--update=${mode}`, "a", "c"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/work/c"), await readFuseFile(fs, "/work/a"));
  });
}

for (const args of [["-p", "--no-preserve=mode"], ["-p", "--no-preserve", "mode"]]) {
  test(`cp ${args.join(" ")} disables mode preservation`, async () => {
    const fs = await fixture();
    await setattrFusePath(fs, "/work/a", { mode: 0o600 });
    await setattrFusePath(fs, "/work/b", { mode: 0o644 });
    const result = await run(fs, [...args, "a", "b"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/work/b")).mode! & 0o777, 0o644);
    assert.equal((await statFusePath(fs, "/work/b")).mtimeNs, 2000000000n);
  });
}

test("cp rejects invalid update and no-preserve values before writing", async () => {
  for (const option of ["--update=invalid", "--no-preserve=invalid"]) {
    const fs = await fixture();
    assert.equal((await run(fs, [option, "a", "b"])).exitCode, 2);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/b")), "y\n");
  }
});

for (const args of [["-u", "--update=all"], ["--update=none", "--update=all"], ["--update=all", "-u"], ["--update=all", "--update"]]) {
  test(`cp applies update options in order: ${args.join(" ")}`, async () => {
    const fs = await fixture();
    await setattrFusePath(fs, "/work/b", { atimeNs: BigInt(3000) * 1000000n, mtimeNs: BigInt(3000) * 1000000n });
    const result = await run(fs, [...args, "a", "b"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/b")), args.at(-1) === "--update=all" ? "x\n" : "y\n");
  });
}

for (const list of ["all", "mode,ownership,timestamps,links,context,xattr"]) {
  test(`cp --no-preserve=${list} disables attributes and allows later preservation`, async () => {
    const fs = await fixture();
    await setattrFusePath(fs, "/work/a", { mode: 0o600 });
    await setattrFusePath(fs, "/work/b", { mode: 0o644 });
    let result = await run(fs, ["-p", `--no-preserve=${list}`, "a", "b"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/work/b")).mode! & 0o777, 0o644);
    assert.notEqual((await statFusePath(fs, "/work/b")).mtimeNs, 2000000000n);
    result = await run(fs, [`--no-preserve=${list}`, "-p", "a", "b"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/work/b")).mode! & 0o777, 0o600);
    assert.equal((await statFusePath(fs, "/work/b")).mtimeNs, 2000000000n);
  });
}
