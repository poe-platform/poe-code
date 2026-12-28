import { mkdirFusePath, writeFuseFile, readFuseFile, symlinkFusePath, readlinkFusePath, readFuseDirectory, statFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource } from "safe-bash-contracts";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { createCpCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/a/b", { recursive: true });
  await mkdirFusePath(fs, "/work/d");
  await writeFuseFile(fs, "/work/a/b/f", new TextEncoder().encode("1\n"));
  await writeFuseFile(fs, "/work/a/g", new TextEncoder().encode("2\n"));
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

for (const source of ["a/b/f", "./a/b/f", "/work/a/b/f"]) {
  test(`cp --parents copies ${source} below the destination`, async () => {
    const fs = await fixture();
    const result = await run(fs, ["--parents", source, "d"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const target = source.startsWith("/") ? "/work/d/work/a/b/f" : "/work/d/a/b/f";
    assert.deepEqual(await readFuseFile(fs, target), await readFuseFile(fs, "/work/a/b/f"));
  });
}

// Recorded GNU cp: --parents retains the traversed tree directory even when
// the following .. places the copied file directly in out.
for (const source of ["tree/../src", "./tree/../src", "tree/../tree/a", "tree/a", "./tree/a"]) {
  for (const parents of [true, false]) {
    test(`cp ${parents ? "--parents " : ""}${source} preserves source traversal and unrelated files`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/work/tree", { recursive: true });
      await mkdirFusePath(fs, "/work/out");
      const files = { src: "SOURCE\n", "tree/a": "A\n", "tree/b": "B\n", dest: "OLD\n", "out/src": "PREVIOUS\n" };
      for (const [path, contents] of Object.entries(files)) {
        await writeFuseFile(fs, `/work/${path}`, new TextEncoder().encode(contents));
        await setattrFusePath(fs, `/work/${path}`, { mtimeNs: 2000000000n });
      }
      const result = await run(fs, [...parents ? ["--parents"] : [], source, "out"]);
      assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
      const copiesSrc = source.endsWith("/src");
      const target = copiesSrc ? "out/src" : parents ? "out/tree/a" : "out/a";
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${target}`)), copiesSrc ? "SOURCE\n" : "A\n");
      for (const [path, contents] of Object.entries(files)) {
        if (path === target) continue;
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${path}`)), contents, path);
        assert.equal((await statFusePath(fs, `/work/${path}`)).mtimeNs, 2000000000n, path);
      }
      for (const [path, names] of [
        ["/work", ["dest", "out", "src", "tree"]],
        ["/work/tree", ["a", "b"]],
        ["/work/out", parents ? ["src", "tree"] : copiesSrc ? ["src"] : ["a", "src"]],
        ...parents ? [["/work/out/tree", copiesSrc ? [] : ["a"]] as const] : [],
      ] as const) {
        assert.deepEqual((await readFuseDirectory(fs, path)).map(entry => new TextDecoder().decode(entry.name)).sort(), names, path);
      }
    });
  }
}

for (const source of ["missing/../a/g", "a/g/../g"]) {
  test(`cp --parents validates source traversal before creating ancestors: ${source}`, async () => {
    const fs = await fixture();
    const result = await run(fs, ["--parents", source, "d"]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOENT|ENOTDIR/u);
    assert.deepEqual(await readFuseDirectory(fs, "/work/d"), []);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/a/g")), "2\n");
  });
}

test("cp --parents resolves a symlink before traversing its parent", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "a/b", "/work/link");
  await writeFuseFile(fs, "/work/g", new TextEncoder().encode("unrelated"));
  const result = await run(fs, ["--parents", "link/../g", "d"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/d/g")), "2\n");
  assert.equal((await statFusePath(fs, "/work/d/link", { followFinal: false })).type, "directory");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/g")), "unrelated");
  assert.equal(await readlinkFusePath(fs, "/work/link"), "a/b");
});

test("cp --parents supports multiple sources, target-directory and no-clobber", async () => {
  const fs = await fixture();
  assert.equal((await run(fs, ["--parents", "-t", "d", "a/b/f", "a/g"])).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/work/d/a/g"), await readFuseFile(fs, "/work/a/g"));
  await writeFuseFile(fs, "/work/a/b/f", new TextEncoder().encode("changed"));
  assert.equal((await run(fs, ["--parents", "-n", "a/b/f", "d"])).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/d/a/b/f")), "1\n");
});

test("cp --parents supports recursive copies and preserved symbolic links", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "f", "/work/a/b/link");
  const result = await run(fs, ["--parents", "-R", "a/b", "d"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/work/d/a/b/f"), await readFuseFile(fs, "/work/a/b/f"));
  assert.equal(await readlinkFusePath(fs, "/work/d/a/b/link"), "f");
});

for (const args of [["a/b/f", "missing"], ["a/b/f", "a/g"], ["-T", "a/b/f", "d"]]) {
  test(`cp --parents requires an existing target directory: ${args.join(" ")}`, async () => {
    const fs = await fixture();
    const result = await run(fs, ["--parents", ...args]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("with --parents, the destination must be a directory"), result.stderr);
    assert.deepEqual(await readFuseDirectory(fs, "/work/d").then(entries => entries.map(entry => new TextDecoder().decode(entry.name))), []);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/a/g")), "2\n");
  });
}

test("cp --parents rejects unsupported directory creation before copying any source", async () => {
  const fs = await fixture();
  Object.defineProperty(fs, "mkdir", { value: undefined });
  const result = await run(fs, ["--parents", "a/g", "a/b/f", "d"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
  assert.deepEqual(await readFuseDirectory(fs, "/work/d").then(entries => entries.map(entry => new TextDecoder().decode(entry.name))), []);
});

test("cp --parents does not overwrite a file blocking a parent directory", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/work/d/a", new TextEncoder().encode("keep"));
  const result = await run(fs, ["--parents", "a/b/f", "d"]);
  assert.equal(result.exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/d/a")), "keep");
  assert.deepEqual(await readFuseFile(fs, "/work/a/b/f"), new TextEncoder().encode("1\n"));
});

test("cp help advertises --parents", async () => {
  const result = await run(await fixture(), ["--help"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("--parents"));
});

// Recorded GNU cp: new ancestors retain these modes and nanosecond timestamps
// with -p/-a.
for (const option of ["-p", "-a"]) {
  test(`cp --parents ${option} preserves new ancestors after copying their contents`, async () => {
    const fs = await fixture();
    const metadata = [
      { path: "a", mode: 0o750, atimeNs: 1000000000n, mtimeNs: 2000000000n },
      { path: "a/b", mode: 0o551, atimeNs: 3000000000n, mtimeNs: 4000000000n },
    ];
    for (const { path, ...attributes } of metadata) await setattrFusePath(fs, `/work/${path}`, attributes);
    const result = await run(fs, ["--parents", option, "a/b/f", "d"]);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    for (const { path, mode, atimeNs, mtimeNs } of metadata) {
      const source = await statFusePath(fs, `/work/${path}`);
      const copied = await statFusePath(fs, `/work/d/${path}`);
      assert.equal(copied.mode! & 0o7777, mode, path);
      assert.equal(copied.atimeNs, atimeNs, path);
      assert.equal(copied.mtimeNs, mtimeNs, path);
      assert.equal(copied.uid, source.uid, path);
      assert.equal(copied.gid, source.gid, path);
    }
    assert.deepEqual(await readFuseFile(fs, "/work/d/a/b/f"), new TextEncoder().encode("1\n"));
  });
}

test("cp --parents -p leaves existing ancestor metadata alone", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/work/d/a/b", { recursive: true });
  await setattrFusePath(fs, "/work/a", { mode: 0o750, atimeNs: 1000000000n, mtimeNs: 2000000000n });
  await setattrFusePath(fs, "/work/d/a", { mode: 0o711, atimeNs: 5000000000n });
  assert.deepEqual(await run(fs, ["--parents", "-p", "a/b/f", "d"]), { exitCode: 0, stdout: "", stderr: "" });
  const existing = await statFusePath(fs, "/work/d/a");
  assert.equal(existing.mode! & 0o7777, 0o711);
  assert.equal(existing.atimeNs, 5000000000n);
  assert.notEqual(existing.mtimeNs, 2000000000n);
  assert.deepEqual(await readFuseFile(fs, "/work/d/a/b/f"), new TextEncoder().encode("1\n"));
});

for (const options of [["-p"], ["--preserve=mode"], [], ["-p", "--no-preserve=mode"]]) {
  for (const deepestExists of [false, true]) {
    test(`cp --parents ${options.join(" ")} with ${deepestExists ? "existing" : "missing"} deepest parent`, async () => {
      const fs = await fixture();
      Object.defineProperty(fs, creationUmask, { value: 0o027 });
      await mkdirFusePath(fs, deepestExists ? "/work/d/a/b" : "/work/d/a", { recursive: true });
      await setattrFusePath(fs, "/work/a", { mode: 0o750 });
      await setattrFusePath(fs, "/work/a/b", { mode: 0o751 });
      await setattrFusePath(fs, "/work/d/a", { mode: 0o711 });
      if (deepestExists) await setattrFusePath(fs, "/work/d/a/b", { mode: 0o710 });
      const result = await run(fs, ["--parents", ...options, "a/b/f", "d"]);
      assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
      const preserveMode = options.length === 1;
      assert.equal((await statFusePath(fs, "/work/d/a")).mode! & 0o7777, !deepestExists && preserveMode ? 0o750 : 0o711);
      assert.equal((await statFusePath(fs, "/work/d/a/b")).mode! & 0o7777, deepestExists ? 0o710 : preserveMode ? 0o751 : 0o750);
      assert.deepEqual(await readFuseFile(fs, "/work/d/a/b/f"), new TextEncoder().encode("1\n"));
    });
  }
}

for (const source of ["a/b/c/f", "./a/b/c/f", "/work/a/b/c/f"]) {
  test(`cp --parents preserves all existing ancestors inside the operand: ${source}`, async () => {
    const fs = await fixture();
    await mkdirFusePath(fs, "/work/a/b/c");
    await writeFuseFile(fs, "/work/a/b/c/f", new TextEncoder().encode("nested\n"));
    const target = source.startsWith("/") ? "/work/d/work" : "/work/d";
    await mkdirFusePath(fs, `${target}/a/b`, { recursive: true });
    await setattrFusePath(fs, "/work", { mode: 0o750 });
    await setattrFusePath(fs, "/work/d", { mode: 0o711 });
    for (const [path, mode] of [["a", 0o751], ["a/b", 0o750]] as const) {
      await setattrFusePath(fs, `/work/${path}`, { mode });
      await setattrFusePath(fs, `${target}/${path}`, { mode: 0o711 });
    }
    assert.deepEqual(await run(fs, ["--parents", "--preserve=mode", source, "d"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, `${target}/a`)).mode! & 0o7777, 0o751);
    assert.equal((await statFusePath(fs, `${target}/a/b`)).mode! & 0o7777, 0o750);
    assert.equal((await statFusePath(fs, "/work/d")).mode! & 0o7777, 0o711);
    assert.deepEqual(await readFuseFile(fs, `${target}/a/b/c/f`), new TextEncoder().encode("nested\n"));
  });
}

test("cp --parents applies umask when mode preservation is disabled", async () => {
  const fs = await fixture();
  Object.defineProperty(fs, creationUmask, { value: 0o027 });
  await setattrFusePath(fs, "/work/a", { mode: 0o777 });
  await setattrFusePath(fs, "/work/a/b", { mode: 0o555 });
  const result = await run(fs, ["--parents", "-p", "--no-preserve=mode", "a/b/f", "d"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await statFusePath(fs, "/work/d/a")).mode! & 0o7777, 0o750);
  assert.equal((await statFusePath(fs, "/work/d/a/b")).mode! & 0o7777, 0o750);
});

test("cp --parents restores ancestor permissions if copying fails", async () => {
  const fs = await fixture();
  await setattrFusePath(fs, "/work/a/b", { mode: 0o551 });
  Object.defineProperty(fs, "open", { value: async () => { throw new FsError("EIO"); } });
  const result = await run(fs, ["--parents", "-p", "a/b/f", "d"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("EIO"), result.stderr);
  assert.equal((await statFusePath(fs, "/work/d/a/b")).mode! & 0o7777, 0o551);
  await assert.rejects(statFusePath(fs, "/work/d/a/b/f"), { code: "ENOENT" });
});

test("cp --parents refuses unsupported ancestor ownership before copying contents", async () => {
  const fs = await fixture();
  const source = await statFusePath(fs, "/work/a/b");
  const lookup = fs.lookup.bind(fs);
  Object.defineProperty(fs, "lookup", { value: async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return entry.attr.ino === source.ino ? { ...entry, attr: { ...entry.attr, uid: source.uid! + 1 } } : entry;
  } });
  const result = await run(fs, ["--parents", "-p", "a/b/f", "d"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("ownership changes are unavailable"), result.stderr);
  await assert.rejects(statFusePath(fs, "/work/d/a/b/f"), { code: "ENOENT" });
});

test("cp --parents refuses unsupported ancestor metadata while copying other sources", async () => {
  const fs = await fixture();
  const source = await statFusePath(fs, "/work/a/b");
  const lookup = fs.lookup.bind(fs);
  Object.defineProperty(fs, "lookup", { value: async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    if (entry.attr.ino !== source.ino) return entry;
    const { mode: ignoredMode, ...attr } = entry.attr;
    return { ...entry, attr };
  } });
  const result = await run(fs, ["--parents", "-p", "a/g", "a/b/f", "d"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/work/d/a/g"), new TextEncoder().encode("2\n"));
  await assert.rejects(statFusePath(fs, "/work/d/a/b/f"), { code: "ENOENT" });
});
