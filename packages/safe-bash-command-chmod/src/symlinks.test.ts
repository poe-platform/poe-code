import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createChmodCommand, evalSyncChmod, type ChmodCommandsOptions } from "./index.js";

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], options: ChmodCommandsOptions = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createChmodCommand(options).execute({
    command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

async function mode(fs: ReturnType<typeof createMemoryFuseFileSystem>, path: string) {
  return (await statFusePath(fs, path, { followFinal: false })).mode! & 0o7777;
}

// GNU coreutils 9.5 chmod.c: -H is the default, -L follows every directory
// link, and -P with -R implies no dereferencing. The last traversal flag wins.
test("recursive chmod selects command-line, logical, or physical symlink traversal", async () => {
  for (const [flags, top, nested] of [
    [[], true, false], [["-H"], true, false], [["-L"], true, true], [["-P"], false, false],
    [["-L", "-H"], true, false], [["-HLP"], false, false], [["-PLHL"], true, true],
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tree");
    await mkdirFusePath(fs, "/outside");
    await writeFuseFile(fs, "/tree/file", Uint8Array.of(1), { mode: 0o600 });
    await writeFuseFile(fs, "/outside/file", Uint8Array.of(2), { mode: 0o600 });
    await symlinkFusePath(fs, "/tree", "/link");
    await symlinkFusePath(fs, "../outside", "/tree/nested");
    assert.deepEqual(await run(fs, ["-R", ...flags, "755", "/link"]), { exitCode: 0, stdout: "", stderr: "" }, flags.join(" "));
    assert.equal(await mode(fs, "/tree/file"), top ? 0o755 : 0o600);
    assert.equal(await mode(fs, "/outside/file"), nested ? 0o755 : 0o600);
  }
});

test("nonrecursive traversal flags still affect a command-line link's referent", async () => {
  for (const flag of ["-H", "-L", "-P", "--dereference"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(1), { mode: 0o600 });
    await symlinkFusePath(fs, "/file", "/link");
    assert.deepEqual(await run(fs, [flag, "-v", "640", "/link"]), {
      exitCode: 0, stdout: "mode of '/link' changed from 0600 (rw-------) to 0640 (rw-r-----)\n", stderr: "",
    });
    assert.equal(await mode(fs, "/file"), 0o640);
    assert.equal(await mode(fs, "/link"), 0o777);
  }
});

test("no-dereference changes link permissions on capable filesystems, including dangling links", async () => {
  for (const flag of ["-h", "--no-dereference", "--no-deref"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(1), { mode: 0o600 });
    await symlinkFusePath(fs, "/file", "/link");
    await symlinkFusePath(fs, "/absent", "/dangling");
    assert.deepEqual(await run(fs, [flag, "-v", "640", "/link", "/dangling"]), {
      exitCode: 0, stdout: "mode of '/link' changed from 0777 (rwxrwxrwx) to 0640 (rw-r-----)\nmode of '/dangling' changed from 0777 (rwxrwxrwx) to 0640 (rw-r-----)\n", stderr: "",
    });
    assert.equal(await mode(fs, "/file"), 0o600);
    assert.equal(await mode(fs, "/link"), 0o640);
    assert.equal(await mode(fs, "/dangling"), 0o640);
  }
});

test("dereference and no-dereference obey the last option, including repeats", async () => {
  for (const flags of [["-h", "--dereference", "-h"], ["--dereference", "-h", "--dereference"]]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(1), { mode: 0o600 });
    await symlinkFusePath(fs, "/file", "/link");
    assert.deepEqual(await run(fs, [...flags, "640", "/link"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(await mode(fs, "/file"), flags.at(-1) === "-h" ? 0o600 : 0o640);
    assert.equal(await mode(fs, "/link"), flags.at(-1) === "-h" ? 0o640 : 0o777);
  }
});

test("dereferencing nested directory links with -H changes their mode without traversing them", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree");
  await mkdirFusePath(fs, "/outside", { mode: 0o700 });
  await writeFuseFile(fs, "/outside/file", Uint8Array.of(1), { mode: 0o600 });
  await symlinkFusePath(fs, "/outside", "/tree/link");
  assert.deepEqual(await run(fs, ["-RH", "--dereference", "755", "/tree"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(await mode(fs, "/outside"), 0o755);
  assert.equal(await mode(fs, "/outside/file"), 0o600);
});

test("no-dereference leaves referent modes alone while -L traverses their children", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree", { mode: 0o700 });
  await writeFuseFile(fs, "/tree/file", Uint8Array.of(1), { mode: 0o600 });
  await symlinkFusePath(fs, "/tree", "/link");
  assert.deepEqual(await run(fs, ["-RLh", "755", "/link"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(await mode(fs, "/link"), 0o755);
  assert.equal(await mode(fs, "/tree"), 0o700);
  assert.equal(await mode(fs, "/tree/file"), 0o755);
});

test("physical recursive traversal rejects explicit dereferencing before changing modes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1), { mode: 0o600 });
  const result = await run(fs, ["-RP", "--dereference", "755", "/file"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("-R --dereference requires either -H or -L"), result.stderr);
  assert.equal(await mode(fs, "/file"), 0o600);
});

test("reference links are dereferenced even when changing the destination link itself", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Uint8Array.of(1), { mode: 0o640 });
  await symlinkFusePath(fs, "/source", "/--dereference");
  await symlinkFusePath(fs, "/source", "/-L");
  assert.deepEqual(await run(fs, ["-h", "--reference", "--dereference", "--", "-L"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(await mode(fs, "/-L"), 0o640);
  assert.equal(await mode(fs, "/--dereference"), 0o777);
});

test("logical traversal detects directory cycles and still processes other operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree");
  await symlinkFusePath(fs, ".", "/tree/loop");
  await writeFuseFile(fs, "/file", Uint8Array.of(1), { mode: 0o600 });
  const result = await run(fs, ["-RL", "755", "/tree", "/file"], { limits: { maxEntries: 8 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("ELOOP"), result.stderr);
  assert.equal(await mode(fs, "/file"), 0o755);
});

test("logical traversal retains root protection and entry quotas", async () => {
  for (const root of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tree");
    await symlinkFusePath(fs, root ? "/" : "/outside", "/tree/link");
    await mkdirFusePath(fs, "/outside");
    await writeFuseFile(fs, "/outside/file", Uint8Array.of(1), { mode: 0o600 });
    const result = await run(fs, ["-RL", "755", "/tree"], { limits: { maxEntries: 2 } });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(root ? "virtual root" : "metadata traversal limit"), result.stderr);
    assert.equal(await mode(fs, "/outside/file"), 0o600);
  }
});

test("sync chmod declines symlink policies without mutating through its follow-only callback", () => {
  for (const flag of ["-H", "-L", "-P", "-h", "--no-dereference", "--dereference"]) {
    assert.equal(evalSyncChmod([flag, "640", "/link"], 0, () => { assert.fail("must use the asynchronous filesystem path"); }), undefined);
  }
});

test("filesystems without link chmod support report an unchanged link and preserve the target", async () => {
  const owner = createMemoryFuseFileSystem();
  await writeFuseFile(owner, "/file", Uint8Array.of(1), { mode: 0o600 });
  await symlinkFusePath(owner, "/file", "/link");
  const fs = new Proxy(owner, { get(target, key) {
    if (key === "setattr") return async (...args: Parameters<NonNullable<typeof owner.setattr>>) => {
      if ((await owner.getattr(args[0])).type === "symlink") throw new FsError("ENOTSUP");
      return owner.setattr!(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  assert.deepEqual(await run(fs, ["-hv", "640", "/link", "/file"]), {
    exitCode: 0, stdout: "neither symbolic link '/link' nor referent has been changed\nmode of '/file' changed from 0600 (rw-------) to 0640 (rw-r-----)\n", stderr: "",
  });
  assert.equal(await mode(owner, "/link"), 0o777);
  assert.equal(await mode(owner, "/file"), 0o640);
});

test("failed dereferencing reports failure, honors quiet, and continues to regular files", async () => {
  for (const quiet of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    await symlinkFusePath(fs, "/absent", "/link");
    await writeFuseFile(fs, "/file", Uint8Array.of(1), { mode: 0o600 });
    const result = await run(fs, ["--dereference", ...(quiet ? ["-f"] : []), "640", "/link", "/file"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    if (quiet) assert.equal(result.stderr, "");
    else assert.ok(result.stderr.includes("ENOENT"), result.stderr);
    assert.equal(await mode(fs, "/file"), 0o640);
    assert.equal(await mode(fs, "/link"), 0o777);
  }
});

test("logical traversal releases references and directory handles on cycles and quota failures", async () => {
  for (const maxDepth of [0, 8]) {
    const owner = createMemoryFuseFileSystem();
    await mkdirFusePath(owner, "/tree");
    await symlinkFusePath(owner, "/tree", "/link");
    await symlinkFusePath(owner, ".", "/tree/loop");
    let references = 0, handles = 0;
    const fs = new Proxy(owner, { get(target, key) {
      if (key === "lookup") return async (...args: Parameters<typeof owner.lookup>) => {
        const entry = await owner.lookup(...args); references++; return entry;
      };
      if (key === "forget") return async (...args: Parameters<typeof owner.forget>) => {
        references -= args[1]; return owner.forget(...args);
      };
      if (key === "opendir") return async (...args: Parameters<typeof owner.opendir>) => {
        const handle = await owner.opendir(...args); handles++; return handle;
      };
      if (key === "releasedir") return async (...args: Parameters<typeof owner.releasedir>) => {
        handles--; return owner.releasedir(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await run(fs, ["-RL", "755", "/link"], { limits: { maxDepth } });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(maxDepth ? "ELOOP" : "metadata traversal limit"), result.stderr);
    assert.equal(references, 0);
    assert.equal(handles, 0);
  }
});

test("logical traversal processes separate aliases to a directory without treating them as cycles", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree");
  await writeFuseFile(fs, "/tree/file", Uint8Array.of(1), { mode: 0o600 });
  await symlinkFusePath(fs, "/tree", "/first");
  await symlinkFusePath(fs, "/tree", "/second");
  const result = await run(fs, ["-RLv", "755", "/first", "/second"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("mode of '/second/file' retained as 0755 (rwxr-xr-x)\n"), result.stdout);
});
