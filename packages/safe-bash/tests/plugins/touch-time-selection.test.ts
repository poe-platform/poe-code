import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { touchCommands } from "../../src/commands/touch/index.js";

// Recorded GNU touch 9.4 results, exercised through the pinned command and Shell.
for (const [options, expected] of [
  ["--time=access --time=modify -d @0", [0n, 0n]],
  ["--time modify --time use -r /reference -d '1 second'", [1577836801123456789n, 1580515201987654321n]],
  ["--time=a --time=m -d @0", [0n, 0n]],
  ["--time mt --time u -r /reference -d '1 second'", [1577836801123456789n, 1580515201987654321n]],
  ["--time=invalid --time=a -d @0", undefined],
  ["--time=at --time=invalid -r /reference", undefined],
  ["--time=invalid --time=access -d @0", undefined],
  ["--time=modify --time=invalid -r /reference", undefined],
] as const) {
  test(`touch through Shell: ${options}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", env: { TZ: "UTC", LC_ALL: "C" } }).use(touchCommands());
    const contents = Uint8Array.of(112, 114, 101, 115, 101, 114, 118, 101, 100, 0, 255);
    try {
      for (const [path, atimeNs, mtimeNs] of [
        ["/target", 1000000011n, 2000000022n],
        ["/second", 1000000011n, 2000000022n],
        ["/reference", 1577836800123456789n, 1580515200987654321n],
      ] as const) {
        await writeFuseFile(fs, path, contents);
        const entry = await resolveFusePath(fs, path);
        try { await fs.setattr!(entry.ino, { atimeNs, mtimeNs }); }
        finally { await entry.forget(); }
      }
      const result = await shell.exec(`touch ${options} /target /new /second`);
      assert.equal(result.exitCode, expected ? 0 : 1, result.stderr);
      assert.equal(result.stdout, "");
      if (expected) assert.equal(result.stderr, "");
      else assert.match(result.stderr, /^touch: invalid argument 'invalid' for '--time'/);
      for (const path of ["/target", "/second"]) {
        const stat = await statFusePath(fs, path);
        assert.deepEqual([stat.atimeNs, stat.mtimeNs], expected ?? [1000000011n, 2000000022n]);
        assert.deepEqual(await readFuseFile(fs, path), contents);
      }
      if (expected) {
        const created = await statFusePath(fs, "/new");
        assert.deepEqual([created.atimeNs, created.mtimeNs], expected);
        assert.deepEqual(await readFuseFile(fs, "/new"), new Uint8Array());
      } else await assert.rejects(statFusePath(fs, "/new"), { code: "ENOENT" });
      const reference = await statFusePath(fs, "/reference");
      assert.deepEqual([reference.atimeNs, reference.mtimeNs], [1577836800123456789n, 1580515200987654321n]);
      assert.deepEqual(await readFuseFile(fs, "/reference"), contents);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

// Recorded GNU touch 9.4: aliases sharing a prefix select the same timestamp.
for (const [values, kind] of [
  [["a", "ac", "acc", "acce", "acces", "access", "at", "ati", "atim", "atime", "u", "us", "use"], "access"],
  [["m", "mo", "mod", "modi", "modif", "modify", "mt", "mti", "mtim", "mtime"], "modify"],
  [["", "invalid", "accessx", "atimex", "usex", "modifyx", "mtimex", "A", "M", "Access", "MTIME"], "invalid"],
] as const) for (const value of values) for (const separator of ["=", " "]) for (const relative of [false, true]) {
  const options = `--time${separator}'${value}' ${relative ? "-r /reference -d '1 second'" : "-d @0"}`;
  test(`touch time prefix through Shell: ${options}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const env = { TZ: "UTC", LC_ALL: "C" };
    const shell = new Shell({ fs, cwd: "/", env }).use(touchCommands());
    const contents = new TextEncoder().encode("preserved");
    try {
      for (const [path, atimeNs, mtimeNs] of [
        ["/target", 1000000011n, 2000000022n],
        ["/reference", 1577836800123456789n, 1580515200987654321n],
      ] as const) {
        await writeFuseFile(fs, path, contents);
        const entry = await resolveFusePath(fs, path);
        try { await fs.setattr!(entry.ino, { atimeNs, mtimeNs }); }
        finally { await entry.forget(); }
      }
      const result = await shell.exec(`touch ${options} /target`);
      assert.equal(result.exitCode, kind === "invalid" ? 1 : 0, result.stderr);
      assert.equal(result.stdout, "");
      if (kind === "invalid") assert.match(result.stderr, /^touch: invalid argument '[^']*' for '--time'/);
      else assert.equal(result.stderr, "");
      const stat = await statFusePath(fs, "/target");
      assert.equal(stat.atimeNs, kind === "access" ? (relative ? 1577836801123456789n : 0n) : 1000000011n);
      assert.equal(stat.mtimeNs, kind === "modify" ? (relative ? 1580515201987654321n : 0n) : 2000000022n);
      const reference = await statFusePath(fs, "/reference");
      assert.deepEqual([reference.atimeNs, reference.mtimeNs], [1577836800123456789n, 1580515200987654321n]);
      for (const path of ["/target", "/reference"]) assert.deepEqual(await readFuseFile(fs, path), contents);
      assert.deepEqual(env, { TZ: "UTC", LC_ALL: "C" });
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
