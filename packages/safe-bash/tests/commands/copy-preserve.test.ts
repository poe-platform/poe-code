import { linkFusePath, mkdirFusePath, readFuseFile, readlinkFusePath, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../src/contracts/index.js";

import { Shell } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";
import { fixture, run } from "./helpers.js";

function view(backing: FuseFileSystem, overrides: { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined }): FuseFileSystem {
  return new Proxy(backing, { get(target, key) {
    const owner = Object.hasOwn(overrides, key) ? overrides : target;
    const member: unknown = Reflect.get(owner, key);
    return typeof member === "function" ? member.bind(owner) : member;
  } });
}

for (const [name, script, stdout] of [
  ["new files, directories and device copies",
    "umask 027; echo x > a; chmod 666 a; cp a b; stat -c %a b; mkdir s; chmod 777 s; cp -r s t; stat -c %a t; cp /dev/null c; stat -c %a c",
    "640\n750\n640\n"],
  ["recursive directory mode restoration",
    "mkdir s; echo x > s/a; chmod 555 s; chmod 666 s/a; umask 077; cp -r s t; stat -c %a t t/a",
    "500\n600\n"],
  ["attributes-only creation",
    "echo x > a; chmod 666 a; umask 077; cp --attributes-only a b; stat -c %a b",
    "600\n"],
  ["existing destinations",
    "echo x > a; echo old > b; mkdir s t; chmod 666 a b; chmod 777 s t; umask 077; cp a b; cp -r s/. t; stat -c %a b t",
    "666\n777\n"],
  ...["-p", "--preserve=mode", "-a"].map(flag => [
    `${flag} mode preservation`,
    `mkdir s; echo x > s/a; chmod 777 s; chmod 666 s/a; umask 077; cp -r ${flag} s t; stat -c %a t t/a`,
    "777\n666\n",
  ]),
]) {
  test(`cp respects umask for ${name}`, async () => {
    const fs = await fixture();
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    try {
      const result = await shell.exec(script!);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
    } finally { await shell.dispose(); }
  });
}

test("cp --preserve=mode copies bytes and permissions through the agent shell", async () => {
  const fs = await fixture({ input: "abc\n", output: "old\n" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("chmod 600 input; cp --preserve=mode input output; stat -c %a output");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "600\n");
    assert.deepEqual(await readFuseFile(fs, "/work/output"), new TextEncoder().encode("abc\n"));
  } finally { await shell.dispose(); }
});

for (const flag of ["-p", "--preserve", "--preserve=mode,ownership,timestamps"]) {
  test(`cp ${flag} preserves mode and original timestamps`, async () => {
    const fs = await fixture({ input: "new\n", output: "old\n" });
    await setattrFusePath(fs, "/work/input", {mode:0o640});
    await setattrFusePath(fs, "/work/input", {atimeNs:BigInt(1_000)*1000000n,mtimeNs:BigInt(2_000)*1000000n});
    const result = await run("cp", [flag, "input", "output"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const stat = await statFusePath(fs, "/work/output");
    assert.equal(stat.mode! & 0o7777, 0o640);
    assert.equal(stat.atimeNs, 1000000000n);
    assert.equal(stat.mtimeNs, 2000000000n);
    assert.equal(stat.uid, (await statFusePath(fs, "/work/input")).uid);
    assert.equal(stat.gid, (await statFusePath(fs, "/work/input")).gid);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "new\n");
  });
}

for (const existing of [false, true]) for (const preserve of [false, true]) {
  test(`cp --attributes-only preserves content, existing=${existing}, preserve=${preserve}`, async () => {
    const backing = await fixture({ input: "new\n", ...(existing ? { output: "old\n" } : {}) });
    await setattrFusePath(backing, "/work/input", {mode:0o600});
    await setattrFusePath(backing, "/work/input", {atimeNs:BigInt(1_000)*1000000n,mtimeNs:BigInt(2_000)*1000000n});
    const fs = view(backing, {
      async write() { assert.fail("attributes-only must not copy content"); },
      async read() { assert.fail("attributes-only must not read content"); },
    });
    const before = existing ? await statFusePath(backing, "/work/output") : undefined;
    const result = await run("cp", ["--attributes-only", ...preserve ? ["-p"] : [], "input", "output"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const stat = await statFusePath(backing, "/work/output");
    if (preserve) {
      assert.equal(stat.mode! & 0o7777, 0o600);
      assert.equal(stat.atimeNs, 1000000000n);
      assert.equal(stat.mtimeNs, 2000000000n);
    } else if (before) {
      assert.equal(stat.mode, before.mode);
      assert.equal(stat.mtimeNs, before.mtimeNs);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/output")), existing ? "old\n" : "");
  });
}

test("cp -Rp restores directory metadata after copying children", async () => {
  const fs = await fixture({ "source/child/file": "payload" });
  await setattrFusePath(fs, "/work/source", {mode:0o550});
  await setattrFusePath(fs, "/work/source", {atimeNs:BigInt(1_000)*1000000n,mtimeNs:BigInt(2_000)*1000000n});
  await setattrFusePath(fs, "/work/source/child", {atimeNs:BigInt(3_000)*1000000n,mtimeNs:BigInt(4_000)*1000000n});
  const result = await run("cp", ["-Rp", "source", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/target")).mode! & 0o7777, 0o550);
  assert.equal((await statFusePath(fs, "/work/target")).mtimeNs, 2000000000n);
  assert.equal((await statFusePath(fs, "/work/target")).atimeNs, 1000000000n);
  assert.equal((await statFusePath(fs, "/work/target/child")).mtimeNs, 4000000000n);
  assert.equal((await statFusePath(fs, "/work/target/child")).atimeNs, 3000000000n);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/child/file")), "payload");
});

test("cp -d copies a dangling symlink without following it", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "missing", "/work/input");
  const result = await run("cp", ["-d", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readlinkFusePath(fs, "/work/output"), "missing");
  await assert.rejects(statFusePath(fs, "/work/missing"), { code: "ENOENT" });
});

for (const args of [["-Rd", "source", "target"], ["-d", "source/one", "source/two", "target"], ["-R", "--preserve=links", "source", "target"]]) {
  test(`cp ${args.join(" ")} preserves hard links between copied files`, async () => {
    const fs = await fixture({ "source/one": "payload" });
    await linkFusePath(fs, "/work/source/one", "/work/source/two");
    if (!args.includes("-R") && !args.includes("-Rd")) await mkdirFusePath(fs, "/work/target");
    const result = await run("cp", args, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    const first = await statFusePath(fs, "/work/target/one"), second = await statFusePath(fs, "/work/target/two");
    assert.equal(first.ino, second.ino);
    assert.notEqual(first.ino, (await statFusePath(fs, "/work/source/one")).ino);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/two")), "payload");
  });
}

for (const [flag, capability] of [["--preserve=mode", "permissions"], ["-p", "timestamps"]] as const) {
  test(`cp ${flag} rejects unsupported ${capability} before copying`, async () => {
    const backing = await fixture({ input: "new", output: "old" });
    const fs = view(backing, { setattr: undefined });
    const result = await run("cp", [flag, "input", "output"], { fs });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/output")), "old");
  });
}

test("cp -p refuses ownership changes that the filesystem cannot perform", async () => {
  const backing = await fixture({ input: "new", output: "old" });
  const native = backing;
  const fs = view(native, { async lookup(...args) {
    const entry = await native.lookup(...args);
    return Buffer.from(args[1]).toString() === "input" ? { ...entry, attr: { ...entry.attr, uid: 42 } } : entry;
  } });
  const result = await run("cp", ["-p", "input", "output"], { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/output")), "old");
});

test("cp preservation forwards cancellation from metadata operations", async () => {
  const backing = await fixture({ input: "new" });
  const controller = new AbortController(), reason = new FsError("ENOTSUP");
  const fs = view(backing, { async setattr(_ino, _changes, _fh, options) {
    assert.ok(options?.signal);
    controller.abort(reason);
    assert.equal(options.signal.reason, reason);
    throw reason;
  } });
  await assert.rejects(run("cp", ["--preserve=mode", "input", "output"], { fs, signal: controller.signal }), error => error === reason);
});

test("cp -d preserves the GNU link topology when the first destination is a symlink", async () => {
  const fs = await fixture({ "source/one": "new", other: "old" });
  await linkFusePath(fs, "/work/source/one", "/work/source/two");
  await mkdirFusePath(fs, "/work/target");
  await symlinkFusePath(fs, "../other", "/work/target/one");
  const result = await run("cp", ["-d", "source/one", "source/two", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/target/one", {followFinal:false})).type, "symlink");
  assert.equal((await statFusePath(fs, "/work/target/two", {followFinal:false})).type, "symlink");
  assert.equal((await statFusePath(fs, "/work/target/one", {followFinal:false})).ino, (await statFusePath(fs, "/work/target/two", {followFinal:false})).ino);
  assert.equal(await readlinkFusePath(fs, "/work/target/two"), "../other");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/two")), "new");
});

test("cp -np skips existing targets without changing their metadata", async () => {
  const fs = await fixture({ input: "new", output: "old" });
  await setattrFusePath(fs, "/work/output", {atimeNs:BigInt(3_000)*1000000n,mtimeNs:BigInt(4_000)*1000000n});
  await setattrFusePath(fs, "/work/input", {mode:0o600});
  const before = await statFusePath(fs, "/work/output");
  const result = await run("cp", ["-np", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await statFusePath(fs, "/work/output"), before);
});

test("cp -d rejects unavailable hard links during preflight", async () => {
  const backing = await fixture({ "source/one": "new", "target/one": "old" });
  await linkFusePath(backing, "/work/source/one", "/work/source/two");
  const fs = view(backing, { link: undefined });
  const result = await run("cp", ["-d", "source/one", "source/two", "target"], { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/target/one")), "old");
  await assert.rejects(statFusePath(backing, "/work/target/two"), { code: "ENOENT" });
});

test("cp --preserve options respect the end-of-options delimiter", async () => {
  const fs = await fixture({ "--preserve=mode": "operand" });
  const result = await run("cp", ["--", "--preserve=mode", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "operand");
});

test("cp rejects unsupported preservation attributes before effects", async () => {
  const fs = await fixture({ input: "new", output: "old" });
  for (const attribute of ["context", "xattr", "all"]) {
    const result = await run("cp", ["--preserve="+attribute, "input", "output"], { fs });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "old");
});

test("cp -dp preserves the initial access time of all copied hard links", async () => {
  const fs = await fixture({ "source/one": "payload" });
  await linkFusePath(fs, "/work/source/one", "/work/source/two");
  await setattrFusePath(fs, "/work/source/one", {atimeNs:BigInt(1_000)*1000000n,mtimeNs:BigInt(2_000)*1000000n});
  await mkdirFusePath(fs, "/work/target");
  const result = await run("cp", ["-dp", "source/one", "source/two", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  for (const name of ["one", "two"]) {
    assert.equal((await statFusePath(fs, "/work/target/"+name)).atimeNs, 1000000000n);
    assert.equal((await statFusePath(fs, "/work/target/"+name)).mtimeNs, 2000000000n);
  }
});

test("cp -d refuses colliding sources without merging their contents", async () => {
  const fs = await fixture({ "a/x": "A", "b/x": "B" });
  await linkFusePath(fs, "/work/a/x", "/work/a/y");
  await mkdirFusePath(fs, "/work/target");
  const result = await run("cp", ["-d", "a/x", "b/x", "a/y", "target"], { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/x")), "A");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/y")), "A");
  assert.equal((await statFusePath(fs, "/work/target/x")).ino, (await statFusePath(fs, "/work/target/y")).ino);
});

test("cp -Rd can populate a copy of a directory without owner write permission", async () => {
  const fs = await fixture({ "source/file": "payload" });
  await setattrFusePath(fs, "/work/source", {mode:0o550});
  const result = await run("cp", ["-Rd", "source", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/file")), "payload");
  assert.equal((await statFusePath(fs, "/work/target")).mode! & 0o7777, 0o550);
});

test("cp restores temporary directory permissions after child cancellation", async () => {
  const backing = await fixture({ "source/file": "payload" });
  await setattrFusePath(backing, "/work/source", {mode:0o550});
  const controller = new AbortController(), reason = new Error("stop copying");
  const fs = view(backing, { async create() {
    controller.abort(reason);
    throw reason;
  } });
  await assert.rejects(run("cp", ["-Rd", "source", "target"], { fs, signal: controller.signal }), error => error === reason);
  assert.equal((await statFusePath(backing, "/work/target")).mode! & 0o7777, 0o550);
});

test("cp preservation combines with backups and target directories", async () => {
  const fs = await fixture({ input: "new", "target/input": "old" });
  await setattrFusePath(fs, "/work/input", {mode:0o600});
  const result = await run("cp", ["--preserve=mode", "-b", "-S", ".bak", "-t", "target", "input"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/target/input")).mode! & 0o7777, 0o600);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/input")), "new");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/input.bak")), "old");
});

for (const suffix of [["-S", "--preserve=timestamps"], ["-bS", "--preserve=timestamps"], ["--suffix", "--preserve=timestamps"]]) {
  test(`cp preserves option-looking suffix values: ${suffix.join(" ")}`, async () => {
    const fs = await fixture({ input: "new", output: "old" });
    await setattrFusePath(fs, "/work/input", {atimeNs:BigInt(1_000)*1000000n,mtimeNs:BigInt(2_000)*1000000n});
    const result = await run("cp", ["-b", ...suffix, "input", "output"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.notEqual((await statFusePath(fs, "/work/output")).mtimeNs, 2000000000n);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output--preserve=timestamps")), "old");
  });
}

test("cp --attributes-only backs up the previous bytes and creates an empty destination", async () => {
  const fs = await fixture({ input: "new", output: "old" });
  await setattrFusePath(fs, "/work/input", {mode:0o600});
  const result = await run("cp", ["--attributes-only", "--preserve=mode", "-b", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output~")), "old");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "");
  assert.equal((await statFusePath(fs, "/work/output")).mode! & 0o7777, 0o600);
});

test("cp -dp backs up existing destinations while preserving hard links", async () => {
  const fs = await fixture({ "source/one": "new", "target/one": "old one", "target/two": "old two" });
  await linkFusePath(fs, "/work/source/one", "/work/source/two");
  await setattrFusePath(fs, "/work/source/one", {atimeNs:BigInt(1_000)*1000000n,mtimeNs:BigInt(2_000)*1000000n});
  const result = await run("cp", ["-dpb", "-t", "target", "source/one", "source/two"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  const one = await statFusePath(fs, "/work/target/one"), two = await statFusePath(fs, "/work/target/two");
  assert.equal(one.ino, two.ino);
  assert.equal(one.mtimeNs, 2000000000n);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/one~")), "old one");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/two~")), "old two");
});

for (const dangling of [false, true]) {
  test(`cp --attributes-only backs up a destination before copying a symlink, dangling=${dangling}`, async () => {
    const fs = await fixture({ output: "old", ...dangling ? {} : { referent: "source" } });
    const linkTarget = dangling ? "missing" : "referent";
    await symlinkFusePath(fs, linkTarget, "/work/input");
    const result = await run("cp", ["-db", "--attributes-only", "input", "output"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(await readlinkFusePath(fs, "/work/input"), linkTarget);
    assert.equal(await readlinkFusePath(fs, "/work/output"), linkTarget);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output~")), "old");
    if (dangling) await assert.rejects(statFusePath(fs, "/work/output"), { code: "ENOENT" });
    else assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/referent")), "source");
  });
}

test("cp refuses a backup suffix that aliases a dangling source entry", async () => {
  const fs = await fixture({ "source/output": "old" });
  await symlinkFusePath(fs, "missing", "/work/source/output.bak");
  await symlinkFusePath(fs, "source", "/work/alias");
  const before = await statFusePath(fs, "/work/source/output.bak", {followFinal:false});
  const result = await run("cp", ["-db", "--attributes-only", "-S", ".bak", "source/output.bak", "alias/output"], { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes("backup would overwrite source or destination"), result.stderr);
  assert.equal(await readlinkFusePath(fs, "/work/source/output.bak"), "missing");
  assert.equal((await statFusePath(fs, "/work/source/output.bak", {followFinal:false})).ino, before.ino);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/source/output")), "old");
});

for (const symlink of [false, true]) {
  test(`cp --attributes-only removes the destination entry when requested, symlink=${symlink}`, async () => {
    const fs = await fixture({ output: "old", ...symlink ? {} : { input: "new" } });
    if (symlink) await symlinkFusePath(fs, "missing", "/work/input");
    await linkFusePath(fs, "/work/output", "/work/retained");
    const result = await run("cp", ["-d", "--attributes-only", "--remove-destination", "input", "output"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/retained")), "old");
    if (symlink) assert.equal(await readlinkFusePath(fs, "/work/output"), "missing");
    else assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "");
  });
}

test("cp restores created directory permissions after child cancellation through the shell", async () => {
  const backing = await fixture({ "source/file": "payload" });
  await setattrFusePath(backing, "/work/source", {mode:0o550});
  const controller = new AbortController(), reason = new Error("stop copying");
  const fs = view(backing, { async create() { controller.abort(reason); throw reason; } });
  const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
  try {
    await assert.rejects(shell.exec("cp -Rd source target", { signal: controller.signal }), error => error === reason);
    assert.equal((await statFusePath(backing, "/work/target")).mode! & 0o7777, 0o550);
  } finally { await shell.dispose(); }
});
