import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDeviceFuseFileSystem, mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/source");
  await writeFuseFile(fs, "/source/file", Uint8Array.of(1, 0, 0, 2));
  await writeFuseFile(fs, "/existing", Uint8Array.of(9));
  return fs;
}

async function run(fs: CommandContext["fs"], args: string[]) {
  let stdout = "", stderr = "";
  const result = await createCpCommand().execute({
    command: "cp", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, stdout, stderr };
}

// GNU permits ordinary copying for reflink=auto/never and sparse=auto/never.
for (const options of [[], ["--reflink=auto"], ["--reflink=never"], ["--sparse=auto"], ["--sparse", "never"], ["--copy-contents"], ["--reflink", "--reflink=never"], ["--sparse=always", "--sparse=never"], ["--reflink=n"], ["--sparse=n"], ["--reflink=au"], ["--sparse", "au"], ["--reflink=al", "--reflink=n"], ["--sparse=al", "--sparse=n"]]) {
  test(`cp preserves bytes with ${options.join(" ") || "default options"}`, async () => {
    const fs = await fixture();
    try {
      assert.deepEqual(await run(fs, [...options, "/source/file", "/copy"]), { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await readFuseFile(fs, "/copy"), Uint8Array.of(1, 0, 0, 2));
    } finally { await fs.destroy(); }
  });
}

// SafeFS has no clone or sparse extent API: required modes must fail before effects.
for (const option of ["--reflink", "--reflink=always", "--sparse=always", "--reflink=al", "--sparse=al"]) {
  test(`cp ${option} reports unsupported capability without replacing or backing up the target`, async () => {
    const fs = await fixture();
    try {
      const result = await run(fs, [option, "-b", "/source/file", "/existing"]);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("unavailable"), result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/existing"), Uint8Array.of(9));
      await assert.rejects(statFusePath(fs, "/existing~"));
    } finally { await fs.destroy(); }
  });
}

for (const option of ["--reflink=invalid", "--sparse=invalid", "--sparse", "--reflink=a", "--sparse=a", "--reflink=", "--sparse="]) {
  test(`cp validates ${option} before copying`, async () => {
    const fs = await fixture();
    try {
      const result = await run(fs, ["/source/file", "/existing", option]);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes(option === "--sparse" ? "requires an argument" : "invalid argument"), result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/existing"), Uint8Array.of(9));
    } finally { await fs.destroy(); }
  });
}

test("cp --reflink does not consume a following operand as its optional value", async () => {
  const fs = await fixture();
  try {
    await writeFuseFile(fs, "/auto", Uint8Array.of(7));
    const result = await run(fs, ["--reflink", "auto", "/copy"]);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes("reflink"), result.stderr);
    await assert.rejects(statFusePath(fs, "/copy"));
  } finally { await fs.destroy(); }
});

for (const strip of [false, true]) {
  test(`cp ${strip ? "strips" : "retains"} source trailing slash semantics`, async () => {
    const fs = await fixture();
    try {
      await symlinkFusePath(fs, "source", "/alias");
      const result = await run(fs, ["-RP", ...strip ? ["--strip-trailing-slashes"] : [], "/alias///", "/copy"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal((await statFusePath(fs, "/copy", { followFinal: false })).type, strip ? "symlink" : "directory");
      if (strip) assert.equal(await readlinkFusePath(fs, "/copy"), "source");
      else assert.deepEqual(await readFuseFile(fs, "/copy/file"), Uint8Array.of(1, 0, 0, 2));
    } finally { await fs.destroy(); }
  });
}

test("cp strips source slashes without stripping a destination's directory requirement", async () => {
  const fs = await fixture();
  try {
    const result = await run(fs, ["--strip-trailing-slashes", "/source/file///", "/existing/"]);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/existing"), Uint8Array.of(9));
  } finally { await fs.destroy(); }
});

for (const mode of ["none-fail", "none-f"]) for (const existing of [false, true]) {
  test(`cp --update=${mode} ${existing ? "diagnoses a skipped destination" : "copies a missing destination"}`, async () => {
    const fs = await fixture();
    const target = existing ? "/existing" : "/copy";
    try {
      const result = await run(fs, [`--update=${mode}`, "-v", "/source/file", target]);
      assert.equal(result.exitCode, existing ? 1 : 0, result.stderr);
      assert.equal(result.stderr, existing ? "cp: not replacing '/existing'\n" : "");
      assert.equal(result.stdout, existing ? "" : "'/source/file' -> '/copy'\n");
      assert.deepEqual(await readFuseFile(fs, target), existing ? Uint8Array.of(9) : Uint8Array.of(1, 0, 0, 2));
    } finally { await fs.destroy(); }
  });
}

test("cp --update=none-fail continues with missing siblings in an existing directory", async () => {
  const fs = await fixture();
  try {
    await mkdirFusePath(fs, "/copy");
    await writeFuseFile(fs, "/copy/file", Uint8Array.of(9));
    await writeFuseFile(fs, "/source/other", Uint8Array.of(7));
    const result = await run(fs, ["-RT", "--update=none-fail", "/source", "/copy"]);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr, "cp: not replacing '/copy/file'\n");
    assert.deepEqual(await readFuseFile(fs, "/copy/file"), Uint8Array.of(9));
    assert.deepEqual(await readFuseFile(fs, "/copy/other"), Uint8Array.of(7));
  } finally { await fs.destroy(); }
});

test("cp --debug implies verbose output and describes the actual copy method", async () => {
  const fs = await fixture();
  try {
    const result = await run(fs, ["--debug", "/source/file", "/copy"]);
    assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: "'/source/file' -> '/copy'\ncopy offload: unsupported, reflink: unsupported, sparse detection: unsupported\n" });
    assert.deepEqual(await readFuseFile(fs, "/copy"), Uint8Array.of(1, 0, 0, 2));
  } finally { await fs.destroy(); }
});

for (const type of ["character", "fifo", "socket"] as const) {
  test(`recursive cp refuses to recreate a ${type} before reading or creating a regular destination`, async () => {
    const fs = await fixture();
    const lookup = fs.lookup;
    let reads = 0;
    const read = fs.read;
    fs.lookup = async (...args) => {
      const entry = await lookup(...args);
      return new TextDecoder().decode(args[1]) === "file" ? { ...entry, attr: { ...entry.attr, type } } : entry;
    };
    fs.read = async (...args) => { reads++; return read(...args); };
    try {
      const result = await run(fs, ["-R", "/source", "/copy"]);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.includes("unavailable"), result.stderr);
      assert.equal(reads, 0);
      await assert.rejects(statFusePath(fs, "/copy/file"));
    } finally { await fs.destroy(); }
  });
}

test("cp --copy-contents explicitly reads the virtual null device during recursion", async () => {
  const backing = await fixture();
  const fs = createDeviceFuseFileSystem(backing);
  try {
    await symlinkFusePath(fs, "/dev/null", "/source/null");
    const result = await run(fs, ["-RL", "--copy-contents", "/source", "/copy"]);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/copy/null"), new Uint8Array());
    assert.deepEqual(await readFuseFile(fs, "/copy/file"), Uint8Array.of(1, 0, 0, 2));
  } finally { await fs.destroy(); await backing.destroy(); }
});

for (const type of ["fifo", "socket"] as const) {
  test(`cp --copy-contents refuses unavailable ${type} reads without opening the source`, async () => {
    const fs = await fixture();
    const lookup = fs.lookup;
    fs.lookup = async (...args) => {
      const entry = await lookup(...args);
      return new TextDecoder().decode(args[1]) === "file" ? { ...entry, attr: { ...entry.attr, type } } : entry;
    };
    const open = fs.open;
    let opened = false;
    fs.open = async (...args) => { opened = true; return open(...args); };
    try {
      const result = await run(fs, ["--copy-contents", "/source/file", "/copy"]);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.includes("unavailable"), result.stderr);
      assert.equal(opened, false);
      await assert.rejects(statFusePath(fs, "/copy"));
    } finally { await fs.destroy(); }
  });
}

test("cp --update=none-fail diagnoses a destination created during publication", async () => {
  const fs = await fixture();
  const create = fs.create!;
  let intercepted = false;
  fs.create = async (parent, name, request) => {
    if (!intercepted && new TextDecoder().decode(name) === "copy") {
      intercepted = true;
      await writeFuseFile(fs, "/copy", Uint8Array.of(9));
    }
    return create(parent, name, request);
  };
  try {
    const result = await run(fs, ["--update=none-fail", "/source/file", "/copy"]);
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "cp: not replacing '/copy'\n" });
    assert.deepEqual(await readFuseFile(fs, "/copy"), Uint8Array.of(9));
  } finally { await fs.destroy(); }
});
