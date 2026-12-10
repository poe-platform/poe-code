import { mkdirFusePath, openFuseFile, readFuseDirectory, readFuseFile, removeFusePath, resolveFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { agentCommands, createMemoryFuseFileSystem, FsError, Shell } from "../../src/index.js";

interface NativeCase {
  name: string;
  populated: boolean;
  existing: boolean;
  argv: string[];
  expected: {
    status: number;
    stdoutBase64: string;
    stderrBase64: string;
    target: {
      exists: boolean;
      bytesBase64?: string;
      size?: number;
      mode?: number;
      type?: string;
    };
  };
}

const native = JSON.parse(readFileSync(new URL("./truncate-ext4.snapshot.json", import.meta.url), "utf8")) as {
  profile: Record<string, unknown>;
  cases: NativeCase[];
};

test("truncate static oracle is the complete bounded GNU 8.30 Linux64 ext4 profile", () => {
  assert.equal(native.profile.platform, "linux");
  assert.equal(native.profile.architecture, "x64");
  assert.equal(native.profile.filesystemType, 0xef53);
  assert.equal(native.profile.blockSize, 4096);
  assert.equal(native.profile.version, "truncate (GNU coreutils) 8.30");
  assert.equal(native.profile.locale, "C");
  assert.equal(native.profile.umask, 0o022);
  assert.equal(native.profile.maximumCapturedFileBytes, 64);
  assert.equal(native.profile.sourceSha256, "2c56bcf96be1e78deea35b74292c31ad18411dc44edda09a7844297d1770f099");
  const names = [
    "maximum-zero", "maximum-one", "maximum-eight", "subtract-to-one", "subtract-to-zero",
    "subtract-below-zero", "extend-overflow", "round-up-overflow", "minimum-too-large",
    "round-down-too-large", "round-up-too-large", "reference-too-large", "round-down-zero",
    "round-up-zero", "absolute-with-reference", "no-create", "directory-then-target"
  ];
  assert.equal(native.cases.length, names.length * 4);
  for (const name of names) for (const populated of [false, true]) for (const existing of [false, true]) {
    assert.equal(native.cases.filter(entry => entry.name === name && entry.populated === populated && entry.existing === existing).length, 1);
  }
});

async function targetEffect(fs: ReturnType<typeof createMemoryFuseFileSystem>): Promise<NativeCase["expected"]["target"]> {
  let stat;
  try {
    stat = await statFusePath(fs, "/work/target");
  } catch (error) {
    if (error instanceof FsError && error.code === "ENOENT") return { exists: false };
    throw error;
  }
  return {
    exists: true,
    bytesBase64: Buffer.from(await readFuseFile(fs, "/work/target", { maxBytes: 64 })).toString("base64"),
    size: Number(stat.size),
    mode: stat.mode! & 0o777,
    type: stat.type
  };
}

for (const entry of native.cases) {
  test(`truncate Linux64 ext4 ${entry.name} populated=${entry.populated} existing=${entry.existing}`, async () => {
    const fs = createMemoryFuseFileSystem({ maxFileBytes: 64, maxRetainedBytes: 1024, maxMetadataUnits: 16 });
    await mkdirFusePath(fs, "/work/reference", { recursive: true });
    if (entry.populated) await writeFuseFile(fs, "/work/reference/child", new TextEncoder().encode("child"));
    if (entry.existing) await writeFuseFile(fs, "/work/target", new TextEncoder().encode("abcdef"), { mode: 0o640 });
    const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(agentCommands());
    try {
      const result = await shell.exec(`truncate ${entry.argv.map(argument => `'${argument.replaceAll("'", "'\\''")}'`).join(" ")}`);
      assert.deepEqual({
        status: result.exitCode,
        stdoutBase64: Buffer.from(result.stdoutBytes).toString("base64"),
        stderrBase64: Buffer.from(result.stderrBytes).toString("base64"),
        target: await targetEffect(fs)
      }, entry.expected);
      assert.equal((await statFusePath(fs, "/work/reference")).type, "directory");
      assert.deepEqual((await readFuseDirectory(fs, "/work/reference")).map(child => Buffer.from(child.name).toString("utf8")), entry.populated ? ["child"] : []);
      if (entry.populated) assert.deepEqual(await readFuseFile(fs, "/work/reference/child"), new TextEncoder().encode("child"));
    } finally {
      await shell.dispose();
    }
  });
}

for (const existing of [false, true]) for (const quota of ["file", "retained"] as const) {
  test(`truncate ext4 Memory quota safety (${quota}, existing=${existing}) preserves effects and recovers`, async () => {
    const fs = createMemoryFuseFileSystem({
      maxFileBytes: quota === "file" ? 8 : 64,
      maxRetainedBytes: quota === "retained" ? 100 : 1024,
      maxMetadataUnits: 8
    });
    await mkdirFusePath(fs, "/work/reference", { recursive: true });
    if (existing) {
      // Seed exact retained bytes, without positioned-write growth capacity.
      const work = await resolveFusePath(fs, "/work");
      try {
        const target = await fs.publish!(work.ino, new TextEncoder().encode("target"),
          (async function* () { yield new TextEncoder().encode("abcdef"); })(), { expected: null, mode: 0o640 });
        await fs.forget(target.ino, 1);
      } finally { await work.forget(); }
    }
    const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(agentCommands());
    try {
      const result = await shell.exec("truncate -r reference '-s<64' target");
      assert.deepEqual({
        status: result.exitCode,
        stdout: result.stdoutBytes,
        stderr: result.stderrBytes,
        target: await targetEffect(fs)
      }, {
        status: 1,
        stdout: new Uint8Array(),
        stderr: new TextEncoder().encode(`truncate: failed to truncate 'target' at 64 bytes: ${quota === "file" ? "File too large" : "No space left on device"}\n`),
        target: { exists: true, bytesBase64: existing ? "YWJjZGVm" : "", size: existing ? 6 : 0, mode: existing ? 416 : 420, type: "file" }
      });
      const recovery = await shell.exec("truncate -r reference '-s<1' target");
      assert.deepEqual([recovery.exitCode, recovery.stdoutBytes, recovery.stderrBytes], [0, new Uint8Array(), new Uint8Array()]);
      assert.deepEqual(await targetEffect(fs), {
        exists: true, bytesBase64: existing ? "YQ==" : "AA==", size: 1, mode: existing ? 416 : 420, type: "file"
      });
    } finally {
      await shell.dispose();
    }
  });
}

test("truncate ext4 Shell cleanup releases actual retained handles on success and overflow", async () => {
  const fs = createMemoryFuseFileSystem({ maxFileBytes: 8, maxRetainedBytes: 100, maxMetadataUnits: 8 });
  const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(agentCommands());
  try {
    for (let attempt = 0; attempt < 12; attempt++) {
      await mkdirFusePath(fs, "/work/reference", { recursive: true });
      await writeFuseFile(fs, "/work/target", new TextEncoder().encode("abcdef"));
      const success = await shell.exec("truncate -r reference '-s<1' target");
      assert.deepEqual([success.exitCode, success.stdoutBytes, success.stderrBytes], [0, new Uint8Array(), new Uint8Array()]);
      const overflow = await shell.exec("truncate -r reference -s+1 target");
      assert.deepEqual([overflow.exitCode, overflow.stdoutBytes, overflow.stderrBytes], [
        1, new Uint8Array(), new TextEncoder().encode("truncate: overflow extending size of file 'target'\n")
      ]);
      assert.deepEqual(await readFuseFile(fs, "/work/target"), Uint8Array.of(97));
      await removeFusePath(fs, "/work", { recursive: true });
    }
  } finally {
    await shell.dispose();
  }
  await mkdirFusePath(fs, "/work/reference", { recursive: true });
  await writeFuseFile(fs, "/work/target", new Uint8Array(8));
  const reference = await openFuseFile(fs, "/work/reference", { flag: "r" });
  await reference.release();
  const target = await openFuseFile(fs, "/work/target", { flag: "r", access: "write" });
  await target.release();
});
