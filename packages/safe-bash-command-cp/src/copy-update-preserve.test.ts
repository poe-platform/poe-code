import { createOverlayFuseFileSystem } from "@poe-code/safe-fs/fs/overlay";
import { linkFusePath, mkdirFusePath, writeFuseFile, setattrFusePath, readFuseFile, statFusePath, symlinkFusePath, readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { createCpCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/source", new TextEncoder().encode("x\n"));
  await setattrFusePath(fs, "/work/source", { atimeNs: BigInt(2000) * 1000000n, mtimeNs: BigInt(2000) * 1000000n });
  return fs;
}

async function run(fs: Awaited<ReturnType<typeof fixture>>, args: string[]) {
  let stdout = "", stderr = "";
  const result = await createCpCommand().execute({
    command: "cp", args, fs: fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, stdout, stderr };
}

for (const [argument, mode] of [["none", "none"], ["older", "older"], ["all", "all"], ["o", "older"], ["a", "all"]]) {
  for (const time of [undefined, 1000, 2000, 3000]) {
    test(`cp --update=${argument} with destination time ${time}`, async () => {
      const fs = await fixture();
      if (time !== undefined) {
        await writeFuseFile(fs, "/work/target", new TextEncoder().encode("y\n"));
        await setattrFusePath(fs, "/work/target", { atimeNs: BigInt(time) * 1000000n, mtimeNs: BigInt(time) * 1000000n });
      }
      const copied = time === undefined || mode === "all" || mode === "older" && time < 2000;
      assert.deepEqual(await run(fs, [`--update=${argument}`, "-v", "source", "target"]), {
        exitCode: 0, stderr: "", stdout: copied ? "'source' -> 'target'\n" : "",
      });
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target")), copied ? "x\n" : "y\n");
      if (!copied) assert.equal((await statFusePath(fs, "/work/target")).mtimeNs, BigInt(time) * 1000000n);
    });
  }
}

for (const args of [["--update=none", "--update=all"], ["--update=none", "-u"], ["--update=none", "--update"]]) {
  test(`cp applies update options in order: ${args.join(" ")}`, async () => {
    const fs = await fixture();
    await writeFuseFile(fs, "/work/target", new TextEncoder().encode("y\n"));
    await setattrFusePath(fs, "/work/target", { atimeNs: BigInt(1000) * 1000000n, mtimeNs: BigInt(1000) * 1000000n });
    assert.deepEqual(await run(fs, [...args, "source", "target"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/work/target"), await readFuseFile(fs, "/work/source"));
  });
}

test("cp --update=none traverses existing directories without overwriting their files", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/work/from");
  await mkdirFusePath(fs, "/work/to");
  await writeFuseFile(fs, "/work/from/existing", new TextEncoder().encode("x"));
  await writeFuseFile(fs, "/work/from/missing", new TextEncoder().encode("new"));
  await writeFuseFile(fs, "/work/to/existing", new TextEncoder().encode("keep"));
  assert.deepEqual(await run(fs, ["-RT", "--update=none", "from", "to"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/to/existing")), "keep");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/to/missing")), "new");
});

test("cp --update=none skips the same file and dangling destination links", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "missing", "/work/link");
  for (const target of ["source", "link"]) {
    assert.deepEqual(await run(fs, ["--update=none", "source", target]), { exitCode: 0, stdout: "", stderr: "" });
  }
  assert.equal(await readlinkFusePath(fs, "/work/link"), "missing");
});

for (const option of ["--u", "--upd", "--pr"]) {
  test(`cp retains the optional argument for ${option}`, async () => {
    const fs = await fixture();
    assert.deepEqual(await run(fs, [option, "source", "target"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/work/target"), await readFuseFile(fs, "/work/source"));
  });
}

test("cp -p --no-preserve=mode copies the reported mode-600 source successfully", async () => {
  const fs = await fixture();
  await setattrFusePath(fs, "/work/source", { mode: 0o600 });
  assert.deepEqual(await run(fs, ["-p", "--no-preserve=mode", "source", "target"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/work/target"), await readFuseFile(fs, "/work/source"));
  assert.equal((await statFusePath(fs, "/work/target")).mtimeNs, 2000000000n);
});

for (const [args, defaultMode, timestamps] of [
  [[], false, false],
  [["--no-preserve=mode"], true, false],
  [["-p", "--no-preserve=mode"], true, true],
  [["--no-preserve=all"], true, false],
  [["-a", "--no-preserve=all"], true, false],
  [["-p", "--no-preserve", "mode,timestamps"], true, false],
  [["--no-preserve=mode", "--preserve=timestamps"], true, true],
  [["--no-preserve=mode", "-p"], false, true],
  [["--no-preserve=all", "-a"], false, true],
  [["--no-preserve=mode", "--preserve=mode"], false, false],
  [["--no-preserve=all", "--preserve=all"], false, true],
] as const) {
  for (const mask of [0o022, 0o002]) {
    test(`cp selects new-file modes with umask ${mask.toString(8)}: ${args.join(" ")}`, async () => {
      const fs = await fixture();
      try {
        Object.defineProperty(fs, creationUmask, { value: mask });
        await setattrFusePath(fs, "/work/source", { mode: 0o640 });
        assert.deepEqual(await run(fs, [...args, "source", "target"]), { exitCode: 0, stdout: "", stderr: "" });
        const stat = await statFusePath(fs, "/work/target");
        assert.equal(stat.mode! & 0o7777, defaultMode ? 0o666 & ~mask : 0o640);
        assert.equal(stat.mtimeNs === 2000000000n, timestamps);
        assert.deepEqual(await readFuseFile(fs, "/work/target"), new TextEncoder().encode("x\n"));
      } finally { await fs.destroy(); }
    });
  }
}

// GNU cp uses 0777 (directories) and 0666 (files), filtered by umask,
// when mode preservation is explicitly disabled.
for (const [args, directoryMode, fileMode] of [
  [[], 0o550, 0o600],
  [["--no-preserve=mode"], 0o750, 0o640],
  [["-p", "--no-preserve=mode"], 0o750, 0o640],
  [["--no-preserve=mode", "-p"], 0o551, 0o600],
] as const) {
  test(`cp selects recursive new-directory modes: ${args.join(" ")}`, async () => {
    const fs = await fixture();
    try {
      Object.defineProperty(fs, creationUmask, { value: 0o027 });
      await mkdirFusePath(fs, "/work/tree/nested", { recursive: true });
      await writeFuseFile(fs, "/work/tree/nested/file", new TextEncoder().encode("contents"));
      await setattrFusePath(fs, "/work/tree/nested/file", { mode: 0o600 });
      for (const path of ["tree", "tree/nested"]) await setattrFusePath(fs, `/work/${path}`, { mode: 0o551 });
      assert.deepEqual(await run(fs, ["-R", ...args, "tree", "target"]), { exitCode: 0, stdout: "", stderr: "" });
      for (const path of ["target", "target/nested"]) {
        assert.equal((await statFusePath(fs, `/work/${path}`)).mode! & 0o7777, directoryMode);
      }
      assert.equal((await statFusePath(fs, "/work/target/nested/file")).mode! & 0o7777, fileMode);
      assert.deepEqual(await readFuseFile(fs, "/work/target/nested/file"), new TextEncoder().encode("contents"));
    } finally { await fs.destroy(); }
  });
}

for (const [args, mode, timestamps] of [
  [["-p", "--no-preserve=mode"], 0o644, true],
  [["--no-preserve=mode", "-p"], 0o600, true],
  [["--preserve=mode,timestamps", "--no-preserve=mode,timestamps"], 0o644, false],
  [["-a", "--no-preserve=all"], 0o644, false],
  [["-p", "--no-preserve", "mode,timestamps"], 0o644, false],
  [["-p", "--no-preserve=context,xattr"], 0o600, true],
  [["-p", "--no-preserve=m"], 0o644, true],
  [["--no-preserve=m", "-p"], 0o600, true],
  [["--preserve=m,time", "--no-preserve=m,t"], 0o644, false],
  [["-a", "--no-preserve=a"], 0o644, false],
  [["-p", "--no-preserve", "m,t"], 0o644, false],
  [["-p", "--no-preserve=c,x"], 0o600, true],
] as const) {
  test(`cp applies preservation options in order: ${args.join(" ")}`, async () => {
    const fs = await fixture();
    await setattrFusePath(fs, "/work/source", { mode: 0o600 });
    await writeFuseFile(fs, "/work/target", new TextEncoder().encode("y\n"));
    await setattrFusePath(fs, "/work/target", { mode: 0o644 });
    assert.deepEqual(await run(fs, [...args, "source", "target"]), { exitCode: 0, stdout: "", stderr: "" });
    const stat = await statFusePath(fs, "/work/target");
    assert.equal(stat.mode! & 0o777, mode);
    assert.equal(stat.mtimeNs === 2000000000n, timestamps);
  });
}

for (const option of ["--update=invalid", "--update=", "--update=n", "--update=non", "--no-preserve=invalid", "--no-preserve=", "--preserve=", "--preserve=timestampz", "--preserve=m,", "--no-preserve=m,,t"]) {
  test(`cp rejects ${option} before modifying its destination`, async () => {
    const fs = await fixture();
    await writeFuseFile(fs, "/work/target", new TextEncoder().encode("keep"));
    const result = await run(fs, [option, "source", "target"]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("invalid argument"), result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target")), "keep");
  });
}

test("cp rechecks planned hard links after copying up the destination directory", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await mkdirFusePath(lower, "/work");
    await writeFuseFile(lower, "/first", Uint8Array.of(7));
    await linkFusePath(lower, "/first", "/second");
    await mkdirFusePath(lower, "/dst");
    const result = await run(fs, ["--preserve=links", "/first", "/second", "/dst"]);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    await writeFuseFile(fs, "/dst/first", Uint8Array.of(8));
    assert.deepEqual(await readFuseFile(fs, "/dst/second"), Uint8Array.of(8));
    assert.deepEqual(await readFuseFile(lower, "/first"), Uint8Array.of(7));
    await assert.rejects(statFusePath(lower, "/dst/first"), { code: "ENOENT" });
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});

test("cp preserves aliases with distinct overlay tokens in a new destination directory", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await mkdirFusePath(lower, "/work/input", { recursive: true });
    await writeFuseFile(lower, "/work/input/first", Uint8Array.of(7));
    await linkFusePath(lower, "/work/input/first", "/work/input/second");
    await mkdirFusePath(upper, "/dst");
    const result = await run(fs, ["-R", "--preserve=links", "/work/input", "/dst"]);
    assert.equal(result.exitCode, 0, result.stderr);
    await writeFuseFile(fs, "/dst/input/first", Uint8Array.of(8));
    assert.deepEqual(await readFuseFile(fs, "/dst/input/second"), Uint8Array.of(8));
    assert.deepEqual(await readFuseFile(lower, "/work/input/first"), Uint8Array.of(7));
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});

for (const args of [["-a"], ["-P", "--preserve=timestamps"], ["-P", "--preserve=all"]]) {
  test(`cp ${args.join(" ")} preserves symlink timestamps without touching its referent`, async () => {
    const fs = await fixture();
    await symlinkFusePath(fs, "source", "/work/link");
    await setattrFusePath(fs, "/work/link", { atimeNs: 123000000n, mtimeNs: 456000000n }, { followFinal: false });
    const referent = await statFusePath(fs, "/work/source");
    assert.deepEqual(await run(fs, [...args, "link", "copy"]), { exitCode: 0, stdout: "", stderr: "" });
    const copied = await statFusePath(fs, "/work/copy", { followFinal: false });
    assert.equal(copied.type, "symlink");
    assert.equal(copied.atimeNs, 123000000n);
    assert.equal(copied.mtimeNs, 456000000n);
    assert.equal(await readlinkFusePath(fs, "/work/copy"), "source");
    const after = await statFusePath(fs, "/work/source");
    assert.equal(after.atimeNs, referent.atimeNs);
    assert.equal(after.mtimeNs, referent.mtimeNs);
  });
}

for (const attribute of ["context", "xattr", "c", "x"]) {
  test(`cp refuses unsupported explicit ${attribute} preservation before writing`, async () => {
    const fs = await fixture();
    await writeFuseFile(fs, "/work/target", new TextEncoder().encode("keep"));
    const result = await run(fs, [`--preserve=${attribute}`, "source", "target"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target")), "keep");
  });
}

for (const attribute of ["all", "a", "mode,ownership,timestamps,links", "m,o,t,l"]) test(`cp --preserve=${attribute} keeps regular-file metadata and hard links`, async () => {
  const fs = await fixture();
  await setattrFusePath(fs, "/work/source", { mode: 0o600 });
  await linkFusePath(fs, "/work/source", "/work/alias");
  await mkdirFusePath(fs, "/work/output");
  assert.deepEqual(await run(fs, [`--preserve=${attribute}`, "source", "alias", "output"]), { exitCode: 0, stdout: "", stderr: "" });
  const source = await statFusePath(fs, "/work/output/source");
  const alias = await statFusePath(fs, "/work/output/alias");
  assert.equal(source.mode! & 0o777, 0o600);
  assert.equal(source.mtimeNs, 2000000000n);
  assert.equal(source.uid, 0);
  assert.equal(source.gid, 0);
  assert.equal(source.ino, alias.ino);
  assert.deepEqual(await readFuseFile(fs, "/work/output/source"), new TextEncoder().encode("x\n"));
});

for (const attribute of ["timestamps", "t", "time"]) test(`cp --preserve=${attribute} copies bytes and timestamps`, async () => {
  const fs = await fixture();
  try {
    assert.deepEqual(await run(fs, [`--preserve=${attribute}`, "source", "target"]), { exitCode: 0, stdout: "", stderr: "" });
    const copied = await statFusePath(fs, "/work/target");
    assert.equal(copied.atimeNs, 2000000000n);
    assert.equal(copied.mtimeNs, 2000000000n);
    assert.deepEqual(await readFuseFile(fs, "/work/target"), new TextEncoder().encode("x\n"));
  } finally { await fs.destroy(); }
});

// Recorded GNU coreutils 9.4 diagnostics in LC_ALL=C.
for (const [args, message] of [
  [[], "missing file operand"],
  [["source"], "missing destination file operand after 'source'"],
  [["-t", "."], "missing file operand"],
  [["--bad", "source", "target"], "unrecognized option '--bad'"],
  [["-Z"], "invalid option -- 'Z'"],
  [["-t"], "option requires an argument -- 't'"],
  [["--target-directory"], "option '--target-directory' requires an argument"],
  [["-ls", "source", "target"], "cannot make both hard and symbolic links"],
] as const) {
  test(`cp reports a usage error for ${args.join(" ")}`, async () => {
    const fs = await fixture();
    try {
      await writeFuseFile(fs, "/work/target", new TextEncoder().encode("keep"));
      assert.deepEqual(await run(fs, [...args]), {
        exitCode: 1, stdout: "", stderr: `cp: ${message}\nTry 'cp --help' for more information.\n`,
      });
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target")), "keep");
    } finally { await fs.destroy(); }
  });
}
