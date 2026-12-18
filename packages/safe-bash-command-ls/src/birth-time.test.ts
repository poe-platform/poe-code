import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, setattrFusePath } from "@poe-code/safe-fs";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

async function list(fs: FuseFileSystem, args: string[]) {
  let stdout = "", stderr = "";
  const result = await createLsCommand().execute({
    command: "ls", args, fs, cwd: "/", env: { TZ: "UTC", LC_ALL: "C" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("ls displays and sorts creation timestamps independently of mtime", async context => {
  const fs = createMemoryFuseFileSystem();
  let seconds = 1;
  context.mock.method(Date, "now", () => seconds * 1000);
  for (const name of ["a", "z"]) {
    await writeFuseFile(fs, `/${name}`, new Uint8Array());
    await setattrFusePath(fs, `/${name}`, { mtimeNs: BigInt(3 - seconds) * 1000000000n });
    seconds++;
  }
  for (const time of ["birth", "creation", "birt", "creat"]) {
    assert.deepEqual(await list(fs, [`--time=${time}`]), { exitCode: 0, stdout: "z\na\n", stderr: "" });
    assert.deepEqual(await list(fs, [`--time=${time}`, "--sort=name"]), { exitCode: 0, stdout: "a\nz\n", stderr: "" });
    assert.deepEqual(await list(fs, ["-ln", `--time=${time}`, "--time-style=+%s", "a", "z"]), {
      exitCode: 0, stdout: "-rw-rw-rw- 1 0 0 0 1 a\n-rw-rw-rw- 1 0 0 0 2 z\n", stderr: "",
    });
  }
  assert.deepEqual(await list(fs, ["--time=mtime"]), { exitCode: 0, stdout: "a\nz\n", stderr: "" });
});

test("ls prints unknown birth times without inventing creation metadata", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  await writeFuseFile(fs, "/z", new Uint8Array());
  await setattrFusePath(fs, "/a", { mtimeNs: 1000000000n });
  await setattrFusePath(fs, "/z", { mtimeNs: 2000000000n });
  const lookup = fs.lookup.bind(fs);
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const attr = { ...entry.attr };
    delete attr.birthtimeNs;
    return { ...entry, attr };
  });
  const getattr = fs.getattr.bind(fs);
  context.mock.method(fs, "getattr", async (...args: Parameters<typeof getattr>) => {
    const stat = { ...await getattr(...args) };
    delete stat.birthtimeNs;
    return stat;
  });
  assert.deepEqual(await list(fs, ["-ln", "--time=birth", "--time-style=+%s", "a"]), {
    exitCode: 0, stdout: "-rw-rw-rw- 1 0 0 0 ? a\n", stderr: "",
  });
  // Unknown birth times tie by name, independently of modification times.
  assert.deepEqual(await list(fs, ["--time=birth", "a", "z"]), { exitCode: 0, stdout: "a\nz\n", stderr: "" });
  assert.deepEqual(await list(fs, ["--time=mtime", "a", "z"]), { exitCode: 0, stdout: "z\na\n", stderr: "" });
});
