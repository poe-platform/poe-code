import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import reference from "./fixtures/backup-reference.json" with { type: "json" };
import longVolumeReference from "./fixtures/long-volume-reference.json" with { type: "json" };
import zeroOffsetVolumeReference from "./fixtures/zero-offset-volume-reference.json" with { type: "json" };
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { isFsError, linkFusePath, symlinkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand, type TarLimits } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], limits: Partial<TarLimits> = {}) {
  const values = createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTarCommand({ limits }).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// GNU tar 1.35: --newer-mtime includes equal and newer files while still
// traversing older directories; --keep-newer-files also keeps equal mtimes.
test("date selection traverses old directories and includes equal modification times", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree");
    for (const [name, time] of [["old", 99n], ["equal", 100n], ["new", 101n]] as const) {
      await writeFuseFile(fs, `/tree/${name}`, Buffer.from(name));
      await setattrFusePath(fs, `/tree/${name}`, { mtimeNs: time * 1_000_000_000n });
    }
    await setattrFusePath(fs, "/tree", { mtimeNs: 1n });
    assert.equal((await run(fs, ["cf", "archive", "--newer-mtime=@100", "--sort=name", "tree"])).exitCode, 0);
    assert.equal((await run(fs, ["tf", "archive"])).stdout, "tree/\ntree/equal\ntree/new\n");
    assert.equal((await run(fs, ["cf", "ordinary", "--sort=name", "tree"])).exitCode, 0);
    assert.equal((await run(fs, ["tf", "ordinary"])).stdout, "tree/\ntree/equal\ntree/new\ntree/old\n");
  } finally { await fs.destroy(); }
});

test("keep-newer skips newer and equal files, and backup preserves the replaced contents", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/f", Buffer.from("archive"));
    await setattrFusePath(fs, "/f", { mtimeNs: 100_000_000_000n });
    assert.equal((await run(fs, ["cf", "archive", "f"])).exitCode, 0);
    for (const time of [100n, 101n]) {
      await writeFuseFile(fs, "/f", Buffer.from("keep"));
      await setattrFusePath(fs, "/f", { mtimeNs: time * 1_000_000_000n });
      const result = await run(fs, ["xf", "archive", "--keep-newer-files"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/f")).toString(), "keep");
    }
    await setattrFusePath(fs, "/f", { mtimeNs: 99_000_000_000n });
    const result = await run(fs, ["xf", "archive", "--keep-newer-files", "--backup=numbered"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/f")).toString(), "archive");
    assert.equal(Buffer.from(await readFuseFile(fs, "/f.~1~")).toString(), "keep");
    assert.equal((await run(fs, ["xf", "archive", "--backup=numbered"])).exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/f.~2~")).toString(), "archive");
  } finally { await fs.destroy(); }
});

test("verify reads back a newly published archive and rejects corruption", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/f", Buffer.from("payload"));
    const good = await run(fs, ["cWf", "archive", "f"]);
    assert.equal(good.exitCode, 0, good.stderr);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (...args) => {
      const result = await publish(...args);
      if (new TextDecoder().decode(args[1]) === "corrupt") await writeFuseFile(fs, "/corrupt", Buffer.from("bad"));
      return result;
    };
    const bad = await run(fs, ["cf", "corrupt", "--verify", "f"]);
    assert.equal(bad.exitCode, 2);
    assert.match(bad.stderr, /truncated|checksum/);
  } finally { await fs.destroy(); }
});

test("sparse creation omits zero blocks and round trips with a neighboring file", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const content = Buffer.alloc(65536); content[0] = 65; content[32768] = 66;
    await writeFuseFile(fs, "/sparse", content);
    await writeFuseFile(fs, "/regular", Buffer.from("neighbor"));
    const created = await run(fs, ["cSf", "archive", "sparse", "regular"]);
    assert.equal(created.exitCode, 0, created.stderr);
    assert.ok((await readFuseFile(fs, "/archive")).length < content.length / 2);
    await mkdirFusePath(fs, "/dest");
    const extracted = await run(fs, ["xf", "archive", "-C", "dest"]);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dest/sparse")), content);
    assert.equal(Buffer.from(await readFuseFile(fs, "/dest/regular")).toString(), "neighbor");
    assert.equal((await run(fs, ["cSf", "limited", "sparse"], { maxEntryBytes: 65535 })).exitCode, 2);
  } finally { await fs.destroy(); }
});

test("one-filesystem includes a mount directory but does not traverse its children", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree/mount", { recursive: true });
    await writeFuseFile(fs, "/tree/local", Buffer.from("local"));
    await writeFuseFile(fs, "/tree/mount/foreign", Buffer.from("foreign"));
    const lookup = fs.lookup.bind(fs);
    const domain = {};
    fs.lookup = async (...args) => {
      const entry = await lookup(...args);
      return { ...entry, attr: { ...entry.attr, identityDomain: domain, dev: new TextDecoder().decode(args[1]) === "mount" || new TextDecoder().decode(args[1]) === "foreign" ? 2n : 1n } };
    };
    const result = await run(fs, ["cf", "archive", "--one-file-system", "--sort=name", "tree"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await run(fs, ["tf", "archive"])).stdout, "tree/\ntree/local\ntree/mount/\n");
    assert.equal((await run(fs, ["cf", "explicit", "--one-file-system", "tree/mount"])).exitCode, 0);
    assert.match((await run(fs, ["tf", "explicit"])).stdout, /foreign/);
  } finally { await fs.destroy(); }
});

test("listed incremental snapshots omit unchanged files and restore deletions only when requested", async t => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree");
    await writeFuseFile(fs, "/tree/keep", Buffer.from("keep"));
    await writeFuseFile(fs, "/tree/remove", Buffer.from("remove"));
    now = 2000;
    const full = await run(fs, ["cf", "full", "-g", "snapshot", "--sort=name", "tree"]);
    assert.equal(full.exitCode, 0, full.stderr);
    await mkdirFusePath(fs, "/dest");
    assert.equal((await run(fs, ["xf", "full", "-C", "dest", "-g", "snapshot"])).exitCode, 0);
    now = 3000;
    await removeFusePath(fs, "/tree/remove");
    await writeFuseFile(fs, "/tree/new", Buffer.from("new"));
    const delta = await run(fs, ["cf", "delta", "--listed-incremental=snapshot", "--sort=name", "tree"]);
    assert.equal(delta.exitCode, 0, delta.stderr);
    assert.equal((await run(fs, ["tf", "delta"])).stdout, "tree/\ntree/new\n");
    const restored = await run(fs, ["xf", "delta", "-C", "dest", "-G"]);
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/dest/tree/keep")).toString(), "keep");
    assert.equal(Buffer.from(await readFuseFile(fs, "/dest/tree/new")).toString(), "new");
    await assert.rejects(readFuseFile(fs, "/dest/tree/remove"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

test("multivolume archives continue a file across explicitly named volumes", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/big", Buffer.alloc(4000, 65));
    const volumes = ["-f", "v1", "-f", "v2", "-f", "v3", "-f", "v4"];
    const created = await run(fs, ["-cM", "-L", "2", "-b", "1", ...volumes, "big"]);
    assert.equal(created.exitCode, 0, created.stderr);
    const restored = await run(fs, ["-xOM", ...volumes]);
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, "A".repeat(4000));
    assert.equal((await run(fs, ["-tM", ...volumes])).stdout, "big\n");
    const missing = await run(fs, ["-tM", "-f", "v1"]);
    assert.equal(missing.exitCode, 2);
    assert.match(missing.stderr, /volume|truncated/);
  } finally { await fs.destroy(); }
});

for (const fixture of zeroOffsetVolumeReference.cases) for (const operation of ["t", "x"]) {
  test(`recorded GNU volumes ${operation} a ${fixture.size}-byte file and its following member`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [index, volume] of fixture.volumes.entries()) await writeFuseFile(fs, `/v${index}`, gunzipSync(Buffer.from(volume, "base64")));
      await mkdirFusePath(fs, "/dest");
      const volumes = fixture.volumes.flatMap((_, index) => ["-f", `v${index}`]);
      assert.deepEqual(await run(fs, [`-${operation}M`, "-b", "1", ...volumes, "-C", "dest"]),
        { exitCode: 0, stdout: operation === "t" ? "data\nafter\n" : "", stderr: "" });
      if (operation === "x") {
        assert.deepEqual((await readFuseDirectory(fs, "/dest")).map(entry => Buffer.from(entry.name).toString()).sort(), ["after", "data"]);
        for (const [name, expected] of Object.entries(fixture.files)) {
          const bytes = await readFuseFile(fs, `/dest/${name}`);
          assert.deepEqual({ size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }, expected);
        }
        const after = await statFusePath(fs, "/dest/after");
        assert.equal(after.mode! & 0o7777, 0o664);
        assert.equal(after.mtimeNs, 1798225700_000_000_000n);
      }
    } finally { await fs.destroy(); }
  });
}

for (const invalid of ["offset", "checksum", "member limit"]) {
  test(`zero-offset GNU volume markers retain ${invalid} validation`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const fixture = zeroOffsetVolumeReference.cases.find(fixture => fixture.size === 1536)!;
      const volumes = fixture.volumes.map(volume => gunzipSync(Buffer.from(volume, "base64")));
      const marker = volumes[1]!.subarray(0, 512);
      if (invalid === "offset") {
        marker[379] = 49;
        marker.fill(32, 148, 156);
        marker.set(Buffer.from(`${marker.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `), 148);
      } else if (invalid === "checksum") marker[0] = 0;
      for (const [index, volume] of volumes.entries()) await writeFuseFile(fs, `/v${index}`, volume);
      const result = await run(fs, ["-tM", ...volumes.flatMap((_, index) => ["-f", `v${index}`])], invalid === "member limit" ? { maxMembers: 2 } : {});
      assert.equal(result.exitCode, 2);
      assert.match(result.stderr, invalid === "offset" ? /continuation does not match/ : invalid === "checksum" ? /checksum mismatch/ : /member\/header limit/);
      assert.equal(result.stdout, "data\n");
    } finally { await fs.destroy(); }
  });
}

for (const length of [99, 100, 101, 121]) for (const size of [17, 4097]) {
  test(`multivolume ${length}-byte names with ${size}-byte payloads use GNU continuation names`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const name = "n".repeat(length);
      await writeFuseFile(fs, `/${name}`, Buffer.alloc(size, 65));
      await writeFuseFile(fs, "/after", Buffer.alloc(4097, 66));
      const names = Array.from({ length: 10 }, (_, index) => `v${index}`);
      const volumes = names.flatMap(name => ["-f", name]);
      assert.deepEqual(await run(fs, ["-cM", "-L", "2", "-b", "1", ...volumes, name, "after"]),
        { exitCode: 0, stdout: "", stderr: "" });
      const continued = [];
      for (const volume of names) {
        let bytes;
        try { bytes = await readFuseFile(fs, `/${volume}`); }
        catch (error) { if (isFsError(error) && error.code === "ENOENT") break; throw error; }
        if (bytes[156] !== 77) continue;
        const raw = bytes.subarray(0, 100);
        continued.push(Buffer.from(raw.subarray(0, raw.indexOf(0) < 0 ? 100 : raw.indexOf(0))).toString());
      }
      assert.ok(continued.includes("after"));
      assert.deepEqual([...new Set(continued)], size === 17 ? ["after"] : [name.slice(0, 100), "after"]);
      await mkdirFusePath(fs, "/restore");
      assert.deepEqual(await run(fs, ["-xM", ...volumes, "-C", "restore"]), { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/restore/${name}`)), Buffer.alloc(size, 65));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/restore/after")), Buffer.alloc(4097, 66));
      assert.equal((await run(fs, ["-tM", ...volumes])).stdout, `${name}\nafter\n`);
    } finally { await fs.destroy(); }
  });
}

for (const prefixSize of [17, 513]) test(`GNU long-name bookkeeping crosses volumes after a ${prefixSize}-byte member`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const name = "n".repeat(121);
    await writeFuseFile(fs, "/before", Buffer.alloc(prefixSize, 80));
    await writeFuseFile(fs, `/${name}`, Buffer.alloc(4097, 65));
    const volumes = Array.from({ length: 6 }, (_, index) => ["-f", `v${index}`]).flat();
    assert.deepEqual(await run(fs, ["-cM", "-L", "2", "-b", "1", ...volumes, "before", name]),
      { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(Buffer.from((await readFuseFile(fs, "/v2")).subarray(0, 100)).toString(), name.slice(0, 100));
    assert.deepEqual(await run(fs, ["-xOM", ...volumes]), { exitCode: 0, stdout: "P".repeat(prefixSize) + "A".repeat(4097), stderr: "" });
  } finally { await fs.destroy(); }
});

for (const name of ["n".repeat(99) + "é", "directory/".repeat(60) + "file"]) {
  test(`GNU continuation preserves the raw prefix of a ${Buffer.byteLength(name)}-byte name`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/source", Buffer.alloc(4097, 65));
      await writeFuseFile(fs, "/after", Buffer.alloc(4097, 66));
      const volumes = Array.from({ length: 25 }, (_, index) => ["-f", `v${index}`]).flat();
      assert.deepEqual(await run(fs, ["-cM", "-L", "1", "-b", "1", ...volumes, `--transform=s|source|${name}|`, "source", "after"]),
        { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(Buffer.from((await readFuseFile(fs, "/v3")).subarray(0, 100)), Buffer.from(name).subarray(0, 100));
      assert.deepEqual(await run(fs, ["-xOM", ...volumes]), { exitCode: 0, stdout: "A".repeat(4097) + "B".repeat(4097), stderr: "" });
    } finally { await fs.destroy(); }
  });
}

test("recorded GNU long-name volumes preserve complete contents and following members", async () => {
  for (const fixture of longVolumeReference.cases) {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [index, volume] of fixture.volumes.entries()) await writeFuseFile(fs, `/v${index}`, gunzipSync(Buffer.from(volume, "base64")));
      const volumes = fixture.volumes.flatMap((_, index) => ["-f", `v${index}`]);
      assert.deepEqual(await run(fs, ["-xOM", ...volumes]), { exitCode: 0, stdout: "P".repeat(fixture.prefixSize ?? 0) + "A".repeat(fixture.size) + "B".repeat(4097), stderr: "" });
      assert.equal((await run(fs, ["-tM", ...volumes])).stdout, `${fixture.prefixSize === null ? "" : "before\n"}${fixture.name}\nafter\n`);
    } finally { await fs.destroy(); }
  }
});

for (const length of [1024, 1020]) test(`README multivolume backup accepts ${length} KiB tapes`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/data");
    const wav = Buffer.alloc(172, 65), png = Buffer.alloc(77, 66);
    await writeFuseFile(fs, "/data/audio.wav", wav);
    await writeFuseFile(fs, "/data/image.png", png);
    assert.deepEqual(await run(fs, ["-cM", "-L", String(length), "-f", "vol1.tar", "-f", "vol2.tar", "data/"]),
      { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await readFuseFile(fs, "/vol1.tar")).length, 10240);
    await assert.rejects(readFuseFile(fs, "/vol2.tar"), { code: "ENOENT" });
    await mkdirFusePath(fs, "/restore");
    assert.equal((await run(fs, ["-xf", "vol1.tar", "-C", "restore"])).exitCode, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/restore/data/audio.wav")), wav);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/restore/data/image.png")), png);
  } finally { await fs.destroy(); }
});

// GNU tar 1.35, a 4000-byte member and -b 3: capacities round up to
// whole records, including continuation headers and the last volume's padding.
for (const [length, sizes] of [[2, [3072, 3072]], [3, [3072, 3072]], [4, [4608, 1536]]] as const) {
  test(`multivolume ${length} KiB capacity matches GNU record boundaries`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/big", Buffer.alloc(4000, 65));
      const volumes = ["-f", "v1", "-f", "v2", "-f", "unused"];
      assert.deepEqual(await run(fs, ["-cM", "-L", String(length), "-b", "3", "--totals", ...volumes, "big"]),
        { exitCode: 0, stdout: "", stderr: "Total bytes written: 6144\n" });
      for (const [index, size] of sizes.entries()) assert.equal((await readFuseFile(fs, `/v${index + 1}`)).length, size);
      await assert.rejects(readFuseFile(fs, "/unused"), { code: "ENOENT" });
      assert.deepEqual(await run(fs, ["-xOM", ...volumes]), { exitCode: 0, stdout: "A".repeat(4000), stderr: "" });
    } finally { await fs.destroy(); }
  });
}

test("multivolume tape length must hold at least one record", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", Buffer.from("data"));
    assert.deepEqual(await run(fs, ["-cM", "-L", "1", "-b", "3", "-f", "archive", "file"]),
      { exitCode: 2, stdout: "", stderr: "tar: tape length must be at least one record\n" });
    await assert.rejects(readFuseFile(fs, "/archive"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

test("rounded tape capacity keeps archive and continuation member limits and atomic publication", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/big", Buffer.alloc(4000, 65));
    const args = ["-cM", "-L", "2", "-b", "3", "-f", "v1", "-f", "v2", "big"];
    for (const [limits, message] of [
      [{ maxArchiveBytes: 6143 }, "archive byte limit exceeded"],
      [{ maxMembers: 1 }, "member/header limit exceeded"],
    ] as const) {
      await writeFuseFile(fs, "/v2", Buffer.from("existing"));
      const result = await run(fs, args, limits);
      assert.equal(result.exitCode, 2);
      assert.ok(result.stderr.includes(message), result.stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/v2")).toString(), "existing");
    }
    assert.equal((await run(fs, args, { maxArchiveBytes: 6144, maxMembers: 2 })).exitCode, 0);
  } finally { await fs.destroy(); }
});

test("verify resolves -C sources and transformed names", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/src"); await writeFuseFile(fs, "/src/f", Buffer.from("f"));
    const result = await run(fs, ["cWf", "archive", "-C", "src", "--transform=s/f/renamed/", "f"]);
    assert.equal(result.exitCode, 0, result.stderr + result.stdout);
  } finally { await fs.destroy(); }
});

test("a failed incremental creation leaves the snapshot unchanged", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree"); await writeFuseFile(fs, "/tree/f", Buffer.from("f"));
    assert.equal((await run(fs, ["cf", "full", "-g", "snapshot", "tree"])).exitCode, 0);
    const snapshot = await readFuseFile(fs, "/snapshot");
    const failed = await run(fs, ["cf", "delta", "-g", "snapshot", "tree", "missing"]);
    assert.equal(failed.exitCode, 2);
    assert.deepEqual(await readFuseFile(fs, "/snapshot"), snapshot);
    const same = await run(fs, ["cf", "snapshot", "-g", "snapshot", "tree"]);
    assert.equal(same.exitCode, 2);
    assert.deepEqual(await readFuseFile(fs, "/snapshot"), snapshot);
  } finally { await fs.destroy(); }
});

test("incremental deletion stays inside the restore root and honors excludes", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree"); await writeFuseFile(fs, "/tree/f", Buffer.from("f"));
    assert.equal((await run(fs, ["cGf", "archive", "tree"])).exitCode, 0);
    await mkdirFusePath(fs, "/dest/tree/stale", { recursive: true });
    await writeFuseFile(fs, "/dest/tree/stale/nested", Buffer.from("delete"));
    await writeFuseFile(fs, "/dest/tree/protected", Buffer.from("keep"));
    await mkdirFusePath(fs, "/outside"); await writeFuseFile(fs, "/outside/f", Buffer.from("outside"));
    await symlinkFusePath(fs, "/outside", "/dest/tree/link");
    const result = await run(fs, ["xGf", "archive", "-C", "dest", "--exclude=tree/protected"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/outside/f")).toString(), "outside");
    assert.equal(Buffer.from(await readFuseFile(fs, "/dest/tree/protected")).toString(), "keep");
    await assert.rejects(readFuseFile(fs, "/dest/tree/stale/nested"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

test("ordinary extraction does not apply incremental deletions", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree");
    assert.equal((await run(fs, ["cGf", "archive", "tree"])).exitCode, 0);
    await mkdirFusePath(fs, "/dest/tree", { recursive: true }); await writeFuseFile(fs, "/dest/tree/keep", Buffer.from("keep"));
    assert.equal((await run(fs, ["xf", "archive", "-C", "dest"])).exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/dest/tree/keep")).toString(), "keep");
  } finally { await fs.destroy(); }
});

test("backup keeps an existing output archive and protects source aliases", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/f", Buffer.from("f")); await writeFuseFile(fs, "/archive", Buffer.from("old"));
    const result = await run(fs, ["cf", "archive", "--backup=simple", "--suffix=.bak", "f"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/archive.bak")).toString(), "old");
    const collision = await run(fs, ["cf", "archive", "--backup=simple", "--suffix=.bak", "archive.bak"]);
    assert.equal(collision.exitCode, 2);
    assert.equal(Buffer.from(await readFuseFile(fs, "/archive.bak")).toString(), "old");
  } finally { await fs.destroy(); }
});

test("backup preserves files replaced by hardlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/f", Buffer.from("new")); await linkFusePath(fs, "/f", "/link");
    assert.equal((await run(fs, ["cf", "archive", "f", "link"])).exitCode, 0);
    await mkdirFusePath(fs, "/dest"); await writeFuseFile(fs, "/dest/link", Buffer.from("old"));
    const result = await run(fs, ["xf", "archive", "-C", "dest", "--backup=simple"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/dest/link~")).toString(), "old");
  } finally { await fs.destroy(); }
});

test("multivolume reading accepts unused names and protects every input volume", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/big", Buffer.alloc(4000, 65));
    const names = ["v1", "v2", "v3", "v4", "unused"].flatMap(name => ["-f", name]);
    assert.equal((await run(fs, ["-cM", "-L2", "-b1", ...names, "big"])).exitCode, 0);
    const listed = await run(fs, ["-tM", ...names]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout, "big\n");
    const before = await readFuseFile(fs, "/v2");
    const extracted = await run(fs, ["-xM", ...names, "--transform=s/big/v2/"]);
    assert.equal(extracted.exitCode, 2);
    assert.deepEqual(await readFuseFile(fs, "/v2"), before);
  } finally { await fs.destroy(); }
});

test("recorded GNU volumes, incremental directory records, and snapshots are accepted", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (let index = 0; index < reference.volumes.length; index++) await writeFuseFile(fs, `/v${index}`, gunzipSync(Buffer.from(reference.volumes[index]!, "base64")));
    const result = await run(fs, ["-xOM", ...reference.volumes.flatMap((_, index) => ["-f", `v${index}`])]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "A".repeat(4000));
    await writeFuseFile(fs, "/full", gunzipSync(Buffer.from(reference.incremental, "base64")));
    await mkdirFusePath(fs, "/tree"); await writeFuseFile(fs, "/tree/stale", Buffer.from("stale"));
    assert.equal((await run(fs, ["xGf", "full"])).exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/tree/f")).toString(), "hello");
    await assert.rejects(readFuseFile(fs, "/tree/stale"), { code: "ENOENT" });
    await writeFuseFile(fs, "/snapshot", Buffer.from(reference.snapshot));
    const delta = await run(fs, ["cf", "delta", "-g", "snapshot", "tree"]);
    assert.equal(delta.exitCode, 0, delta.stderr);
  } finally { await fs.destroy(); }
});

for (const format of ["pax", "gnu"]) test(`sparse ${format} handles all-zero files and partial final blocks`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/zero", Buffer.alloc(32769));
    const tail = Buffer.alloc(32769); tail[32768] = 90; await writeFuseFile(fs, "/tail", tail);
    const created = await run(fs, ["cSf", "archive", "-b1", `--format=${format}`, "zero", "tail"], { maxArchiveBytes: 8192 });
    assert.equal(created.exitCode, 0, created.stderr);
    await mkdirFusePath(fs, "/dest");
    assert.equal((await run(fs, ["xf", "archive", "-C", "dest"])).exitCode, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dest/zero")), Buffer.alloc(32769));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dest/tail")), tail);
  } finally { await fs.destroy(); }
});

test("incremental directory metadata and snapshots obey byte limits", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree"); await writeFuseFile(fs, "/tree/file", Buffer.from("f"));
    const limited = await run(fs, ["cGf", "archive", "tree"], { maxPaxBytes: 4 });
    assert.equal(limited.exitCode, 2); assert.match(limited.stderr, /incremental directory byte limit/);
    await assert.rejects(readFuseFile(fs, "/archive"), { code: "ENOENT" });
    const snapshot = await run(fs, ["cf", "archive", "-g", "snapshot", "tree"], { maxFilesFromBytes: 8 });
    assert.equal(snapshot.exitCode, 2); assert.match(snapshot.stderr, /snapshot byte limit/);
    await assert.rejects(readFuseFile(fs, "/snapshot"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

test("multivolume rejects a mismatched continuation before yielding its payload", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const volumes = reference.volumes.map(value => gunzipSync(Buffer.from(value, "base64")));
    for (const [index, bytes] of volumes.entries()) await writeFuseFile(fs, `/v${index}`, bytes);
    await writeFuseFile(fs, "/v1", volumes[2]!);
    const result = await run(fs, ["-xOM", ...volumes.flatMap((_, index) => ["-f", `v${index}`])]);
    assert.equal(result.exitCode, 2); assert.match(result.stderr, /continuation does not match/);
    assert.equal(result.stdout.length, 1536);
  } finally { await fs.destroy(); }
});

test("backup also protects archives replaced by append", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/f", Buffer.from("f")); await writeFuseFile(fs, "/g", Buffer.from("g"));
    assert.equal((await run(fs, ["cf", "archive", "f"])).exitCode, 0);
    const original = await readFuseFile(fs, "/archive");
    const result = await run(fs, ["rf", "archive", "--backup=simple", "g"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/archive~"), original);
    assert.equal((await run(fs, ["tf", "archive"])).stdout, "f\ng\n");
  } finally { await fs.destroy(); }
});

test("incremental backups retain writes at the snapshot timestamp boundary", async t => {
  t.mock.method(Date, "now", () => 1000);
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree"); await writeFuseFile(fs, "/tree/f", Buffer.from("before"));
    assert.equal((await run(fs, ["cf", "full", "-g", "snapshot", "tree"])).exitCode, 0);
    await writeFuseFile(fs, "/tree/f", Buffer.from("after"));
    assert.equal((await run(fs, ["cf", "delta", "-g", "snapshot", "tree"])).exitCode, 0);
    const result = await run(fs, ["xOf", "delta", "tree/f"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "after");
  } finally { await fs.destroy(); }
});
