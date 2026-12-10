import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource, type FuseFileSystem } from "../../src/contracts/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { evalSyncRealpath } from "../../src/shell/sync-extra-evaluators.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { MockS3Client, createS3FuseFileSystem } from "../../src/fs/s3/index.js";
import { Shell } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";
import { createWebDavFuseFileSystem } from "../../src/fs/webdav/index.js";
import { MockDav } from "../fs/webdav/mock.js";

for (const strip of ["", "--strip"]) {
  for (const [strict, permissive] of [
    ["-m -e", "-e -m"],
    ["-me", "-em"],
    ["--canonicalize-missing --canonicalize-existing", "--canonicalize-existing --canonicalize-missing"],
    ["-e -m -e", "-m -e -m"],
    ["-m --canonicalize-existing", "-e --canonicalize-missing"],
  ]) {
    test(`realpath ${strip} uses the last canonicalization mode: ${strict}`, async context => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/work/Changed folder", { recursive: true });
      await writeFuseFile(fs, "/work/Changed folder/Existing.dat", new TextEncoder().encode("fixture"));
      const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
      context.after(() => shell.dispose());
      for (const operand of ["Changed folder/Absent.dat", "Absent folder/Absent.dat"]) {
        const rejected = await shell.exec(`realpath ${strip} ${strict} --relative-to=. -- '${operand}'`);
        assert.equal(rejected.exitCode, 1);
        assert.equal(rejected.stdout, "");
        assert.match(rejected.stderr, /realpath: .*no such file or directory/iu);
        const accepted = await shell.exec(`realpath ${strip} ${permissive} --relative-to=. -- '${operand}'`);
        assert.equal(accepted.exitCode, 0, accepted.stderr);
        assert.equal(accepted.stdout, `${operand}\n`);
        assert.equal(accepted.stderr, "");
      }
      const existing = await shell.exec(`realpath ${strip} ${strict} --relative-to=. -- 'Changed folder/Existing.dat'`);
      assert.equal(existing.exitCode, 0, existing.stderr);
      assert.equal(existing.stdout, "Changed folder/Existing.dat\n");
      for (const relative of ["--relative-to", "--relative-base"]) {
        const rejected = await shell.exec(`realpath ${strip} ${strict} ${relative}='/Absent base' /work`);
        assert.equal(rejected.exitCode, 1);
        assert.equal(rejected.stdout, "");
        const accepted = await shell.exec(`realpath ${strip} ${permissive} ${relative}='/Absent base' /work`);
        assert.equal(accepted.exitCode, 0, accepted.stderr);
        assert.equal(accepted.stdout, relative === "--relative-to" ? "../work\n" : "/work\n");
      }
    });
  }
}

function observe(fs: FuseFileSystem) {
  const calls: { method: string; name?: string }[] = [];
  const view = new Proxy(fs, { get(target, property) {
    const original: unknown = Reflect.get(target, property);
    if (typeof original !== "function") return original;
    return (...args: unknown[]) => {
      calls.push({ method: String(property), ...(property === "lookup" ? { name: new TextDecoder().decode(args[1] as Uint8Array) } : {}) });
      return Reflect.apply(original, target, args);
    };
  } });
  return { view, calls };
}

async function execute(
  fs: FuseFileSystem, args: string[], signal = new AbortController().signal,
  output = { stdout: "", stderr: "" }, command = "realpath",
) {
  const definition = filesystemCommands().find(candidate => candidate.name === command);
  assert.ok(definition);
  const decoder = new TextDecoder();
  const result = await definition.execute({
    command, args, fs, cwd: "/", env: {}, signal, stdin: toByteSource(""),
    stdout: { async write(chunk) { output.stdout += decoder.decode(chunk); } },
    stderr: { async write(chunk) { output.stderr += decoder.decode(chunk); } },
  });
  return { ...result, ...output };
}

test("realpath -m resolves missing suffixes with bounded native lookups", async () => {
  const fs = createMemoryFuseFileSystem();
  const observed = observe(fs);
  const path = `/${Array<string>(64).fill("absent").join("/")}`;
  const result = await execute(observed.view, ["-m", path]);
  assert.deepEqual(result, { exitCode: 0, stdout: `${path}\n`, stderr: "" });
  const lookups = observed.calls.filter(call => call.method === "lookup");
  assert.ok(lookups.length <= 2 * 64 + 1);
  assert.ok(lookups.every(call => call.name === "absent"));
});

for (const alias of ["-E", "--canonicalize", "-L", "--logical", "-P", "--physical", "-q", "--quiet"]) {
  test(`realpath accepts ${alias} for an existing file through Shell`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/Changed folder");
    await writeFuseFile(fs, "/Changed folder/Changed item.dat", new TextEncoder().encode("Changed12\r\n"));
    const shell = new Shell({ fs: fs }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(`realpath ${alias} --relative-to="/Changed folder" -- "/Changed folder/Changed item.dat"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Changed item.dat\n");
    assert.equal(result.stderr, "");
  });
}

test("realpath uses the last canonicalization and traversal modes", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/target/deep", { recursive: true });
  await writeFuseFile(fs, "/target/deep/file", new TextEncoder().encode("content"));
  await symlinkFusePath(fs, "/target/deep", "/link");
  assert.equal((await execute(fs, ["-L", "/link/../deep/file"])).exitCode, 1);
  assert.deepEqual(await execute(fs, ["-L", "-P", "/link/../deep/file"]), { exitCode: 0, stdout: "/target/deep/file\n", stderr: "" });
  assert.equal((await execute(fs, ["-e", "-E", "/absent"])).exitCode, 0);
  assert.equal((await execute(fs, ["-E", "-e", "/absent"])).exitCode, 1);
  assert.equal((await execute(fs, ["-e", "-m", "/absent/deep"])).exitCode, 0);
  assert.equal((await execute(fs, ["-m", "-e", "/absent/deep"])).exitCode, 1);
});

test("realpath quiet suppresses operand diagnostics while continuing successful operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("content"));
  for (const quiet of ["-q", "--quiet"]) {
    assert.deepEqual(await execute(fs, [quiet, "-e", "/absent", "/file"]), { exitCode: 1, stdout: "/file\n", stderr: "" });
  }
});

for (const option of ["--relative-to", "--relative-base"]) {
  test(`realpath -m admits owned resolution for ${option}`, async () => {
    const observed = observe(createMemoryFuseFileSystem());
    const result = await execute(observed.view, ["-m", `${option}=/missing/deeper`, "/"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, option === "--relative-to" ? "../..\n" : "/\n");
    assert.ok(observed.calls.some(call => call.method === "lookup" && call.name === "missing"));
  });
}

for (const phase of ["descent", "reconstruction"]) {
  test(`realpath -m yields during ${phase} and preserves output before cancellation`, async () => {
    const fs = createMemoryFuseFileSystem();
    const args = ["-m", "/", `/${Array<string>(96).fill("missing").join("/")}`];
    const baseline = observe(fs);
    await execute(baseline.view, args);
    const operationCount = baseline.calls.length;
    const controller = new AbortController();
    const reason = phase === "reconstruction" ? 0 : { phase };
    let handle: ReturnType<typeof setImmediate> | undefined;
    let calls = 0;
    const view = new Proxy(fs, { get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls++;
        if (calls === (phase === "descent" ? 5 : operationCount)) handle = setImmediate(() => controller.abort(reason));
        return Reflect.apply(value, target, args);
      };
    } });
    const output = { stdout: "", stderr: "" };
    try {
      await assert.rejects(execute(view, args, controller.signal, output), error => error === reason);
      assert.equal(output.stdout, "/\n");
      assert.equal(output.stderr, "");
      if (phase === "descent") assert.ok(calls < operationCount);
    } finally { if (handle !== undefined) clearImmediate(handle); }
  });
}

for (const reason of [false, 0, "", null]) {
  test(`realpath -m preserves ${JSON.stringify(reason)} cancellation from native lookup`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    fs.lookup = async () => { controller.abort(reason); throw new FsError("ENOENT"); };
    await assert.rejects(execute(fs, ["-m", "/missing"], controller.signal), error => error === reason);
  });
}

test("realpath -m pre-abort does not invoke the filesystem", async () => {
  const observed = observe(createMemoryFuseFileSystem());
  const controller = new AbortController();
  controller.abort(false);
  await assert.rejects(execute(observed.view, ["-m", "/missing"], controller.signal), error => error === false);
  assert.deepEqual(observed.calls, []);
});

test("realpath -m accepts regular-file intermediate components", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  await writeFuseFile(fs, "/input", new Uint8Array([65]));
  const observed = observe(fs);
  for (const view of [observed.view, observe(fs).view]) {
    for (const flags of [["-m"], ["-e", "-m"], ["-em"], ["--canonicalize-existing", "--canonicalize-missing"]]) {
      for (const path of ["/file/child", "/file/child/grandchild"]) {
        assert.deepEqual(await execute(view, [...flags, "--relative-to=/", path]), {
          exitCode: 0, stdout: `${path.slice(1)}\n`, stderr: "",
        });
      }
    }
    assert.equal((await execute(view, ["-e", "/file/child"])).exitCode, 1);
    assert.equal((await execute(view, ["/file/child"])).exitCode, 1);
    const copy = await execute(view, ["/input", "/file/child"], undefined, undefined, "cp");
    assert.equal(copy.exitCode, 1);
    assert.match(copy.stderr, /ENOTDIR/);
  }
  assert.deepEqual(await readFuseFile(fs, "/file"), new Uint8Array());
});

test("registered Shell realpath -m accepts regular prefixes on memory, quota, S3 and WebDAV filesystems", async context => {
  const filesystems = [
    createMemoryFuseFileSystem(),
    createQuotaFuseFileSystem(createMemoryFuseFileSystem(), { maxBytes: 1024 }),
    createS3FuseFileSystem({ bucket: "bucket", transport: new MockS3Client({ buckets: ["bucket"] }) }),
    createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: new MockDav().fetch }),
  ];
  const bytes = new TextEncoder().encode("unchanged\r\n");
  for (const fs of filesystems) {
    await mkdirFusePath(fs, "/work/Changed folder", { recursive: true });
    await writeFuseFile(fs, "/work/Changed folder/Changed file.dat", bytes);
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    context.after(() => shell.dispose());
    for (const flags of ["-m", "-e -m", "-em", "--canonicalize-existing --canonicalize-missing", "-sm"]) {
      const result = await shell.exec(`realpath ${flags} --relative-to=. -- 'Changed folder/Changed file.dat/child/grandchild'`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "Changed folder/Changed file.dat/child/grandchild\n");
      assert.equal(result.stderr, "");
    }
    assert.deepEqual(await readFuseFile(fs, "/work/Changed folder/Changed file.dat"), bytes);
  }
});

for (const method of ["lookup", "getattr"] as const) {
  test(`realpath -m preserves native ${method} refusal`, async () => {
    const fs = createMemoryFuseFileSystem();
    const refusal = new FsError("ENOTSUP", { syscall: method, path: "/missing/child" });
    fs[method] = async () => { throw refusal; };
    assert.deepEqual(await execute(fs, ["-m", "/missing/child"]), {
      exitCode: 1, stdout: "", stderr: `realpath: ${refusal.message}\n`,
    });
  });
}

test("realpath -m resolves missing suffixes through native quota controls", async () => {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), { maxBytes: 1 });
  assert.deepEqual(await execute(fs, ["-m", "/missing/child"]), {
    exitCode: 0, stdout: "/missing/child\n", stderr: "",
  });
});

test("realpath -m does not yield away an immediate fatal native error", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const fatal = new FsError("EACCES", { syscall: "lookup", path: "/missing" });
  let handle: ReturnType<typeof setImmediate> | undefined;
  fs.lookup = async () => {
    handle = setImmediate(() => controller.abort("later cancellation"));
    throw fatal;
  };
  try {
    const result = await execute(fs, ["-m", "/missing"], controller.signal);
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: `realpath: ${fatal.message}\n` });
    assert.equal(controller.signal.aborted, false);
  } finally { if (handle !== undefined) clearImmediate(handle); }
});

test("realpath -m native paths resolve dot-dot, links and slash folds", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/existing/child", { recursive: true });
  await symlinkFusePath(fs, "/existing/child", "/link");
  await symlinkFusePath(fs, "/absent", "/dangling");
  const cases = [
    ["/existing/child", "/existing/child"], ["/missing/deeper", "/missing/deeper"],
    ["/link/../new", "/existing/new"], ["/missing/../link/new", "/existing/child/new"],
    ["/existing/child/", "/existing/child"], ["/dangling/", "/absent"],
    ["//missing//../new/.", "/new"], ["/missing/../../new", "/new"],
  ];
  for (const [path, expected] of cases) {
    assert.ok(path);
    for (const view of [fs]) {
      assert.deepEqual(await execute(view, ["-m", path]), { exitCode: 0, stdout: `${expected}\n`, stderr: "" });
    }
  }
  for (const view of [fs]) {
    const result = await execute(view, ["-m", "/dangling", "/dangling/child", "/"]);
    assert.deepEqual(result, { exitCode: 0, stdout: "/absent\n/absent/child\n/\n", stderr: "" });
  }
});

test("realpath -m preserves the small native lexical corpus", async context => {
  const paths = ["/", "/.__realpath_645_absent__/child", "/.__realpath_645_absent__/../other"];
  const native = spawnSync("realpath", ["-m", ...paths], { encoding: "utf8", timeout: 1000, env: { ...process.env, LC_ALL: "C" } });
  if (native.error && "code" in native.error && native.error.code === "ENOENT") { context.skip("native realpath unavailable"); return; }
  assert.ifError(native.error);
  assert.equal(native.signal, null);
  if (native.status === 1 && native.stdout === "" && native.stderr.startsWith("realpath: illegal option -- m\n")) {
    context.skip("native realpath lacks -m support"); return;
  }
  assert.equal(native.status, 0, native.stderr);
  const result = await execute(createMemoryFuseFileSystem(), ["-m", ...paths]);
  assert.deepEqual(result, { exitCode: native.status, stdout: native.stdout, stderr: native.stderr });
});

test("realpath -e and readlink -e/-m preserve canonicalization modes", async () => {
  const observed = observe(createMemoryFuseFileSystem());
  assert.equal((await execute(observed.view, ["-e", "/missing"])).exitCode, 1);
  assert.equal((await execute(observed.view, ["-e", "/missing"], undefined, undefined, "readlink")).exitCode, 1);
  assert.deepEqual(await execute(observed.view, ["-m", "/missing"], undefined, undefined, "readlink"), {
    exitCode: 0, stdout: "/missing\n", stderr: "",
  });
});

for (const flags of ["-m", "--canonicalize-missing"]) {
  test(`realpath ${flags} resolves dangling chains and cycles like readlink -m`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/deep/inside", { recursive: true });
    await symlinkFusePath(fs, "deep/inside", "/work/link");
    await symlinkFusePath(fs, "absent/target", "/work/dangling");
    await symlinkFusePath(fs, "dangling", "/work/chain");
    await symlinkFusePath(fs, "cycle", "/work/cycle");
    await symlinkFusePath(fs, "second", "/work/first");
    await symlinkFusePath(fs, "first", "/work/second");
    for (const [path, expected] of [
      ["/work/dangling/child", "/work/absent/target/child"],
      ["/work/chain/child", "/work/absent/target/child"],
      ["/work/cycle/child", "/work/cycle/child"],
      ["/work/first/child", "/work/first/child"],
      ["/work/absent/../link/file", "/work/deep/inside/file"],
    ]) {
      for (const view of [fs]) {
        for (const command of ["realpath", "readlink"]) {
          assert.deepEqual(await execute(view, [flags, path!], undefined, undefined, command), {
            exitCode: 0, stdout: `${expected}\n`, stderr: "",
          });
        }
      }
    }
  });
}

test('logical synchronous realpath resolves relative operands before canonicalization', () => {
  assert.equal(evalSyncRealpath(['-Lm', 'missing/../target'], '/work', () => undefined), '/work/target\n');
});
