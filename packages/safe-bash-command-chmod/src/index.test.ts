import { mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createChmodCommand, createChmodCommands, chmodCommands, type ChmodLimits } from "./index.js";
test("chmod exports its command and plugin", () => {
  assert.equal(createChmodCommand().name, "chmod");
  assert.equal(createChmodCommands().length, 1);
  assert.equal(chmodCommands().name, "chmod-commands");
});

import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { evalSyncChmod } from "./command.js";

async function run(args: string[], fs = createMemoryFuseFileSystem(), umask = 0, limits: Partial<ChmodLimits> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createChmodCommand({ umask, limits }).execute({
    command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("chmod accepts root controls with minus modes and reference operands", async () => {
  for (const option of ["--preserve-root", "--no-preserve-root"]) {
    for (const [mode, expected] of [["-r", 0o333], ["-w", 0o555], ["-x", 0o666], ["-rx", 0o222], ["-002", 0o775]] as const) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/file", new Uint8Array(), { mode: 0o777 });
      assert.deepEqual(await run([option, mode, "/file"], fs), { exitCode: 0, stdout: "", stderr: "" });
      assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, expected);
      let syncMode = 0o777;
      assert.equal(evalSyncChmod([option, mode, "/file"], 0, (_path, change) => {
        syncMode = change({ type: "file", mode: syncMode });
        return true;
      }), "");
      assert.equal(syncMode, expected);
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/--no-preserve-root", new Uint8Array(), { mode: 0o640 });
    await writeFuseFile(fs, "/file", new Uint8Array(), { mode: 0o777 });
    assert.equal((await run([option, "--reference", "--no-preserve-root", "/file"], fs)).exitCode, 0);
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o640);
  }
});

test("chmod root controls obey the last option and canonical root aliases", async () => {
  for (const target of ["/", "/root-link"]) {
    for (const controls of [[], ["--preserve-root"], ["--no-preserve-root", "--preserve-root"], ["--no-preserve-root"], ["--preserve-root", "--no-preserve-root"]]) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/tree");
      await writeFuseFile(fs, "/tree/file", Uint8Array.of(7), { mode: 0o640 });
      await symlinkFusePath(fs, "/", "/root-link");
      const allowed = controls.at(-1) === "--no-preserve-root";
      const result = await run(["-R", ...controls, "755", target], fs);
      assert.equal(result.exitCode, allowed ? 0 : 1, result.stderr);
      assert.equal((await statFusePath(fs, "/tree/file")).mode! & 0o777, allowed ? 0o755 : 0o640);
      assert.deepEqual(await readFuseFile(fs, "/tree/file"), Uint8Array.of(7));
    }
  }
});

for (const files of [12, 180]) test(`chmod releases recursive lookup references while traversing ${files} files`, async () => {
  const owner = createMemoryFuseFileSystem();
  await mkdirFusePath(owner, "/tree");
  for (let index = 0; index < files; index++) await writeFuseFile(owner, `/tree/file-${index}`, Uint8Array.of(index), { mode: 0o600 });
  const native = owner;
  let outstanding = 0, highWater = 0;
  const fs = new Proxy(native, { get(target, key) {
    if (key === "lookup") return async (...args: Parameters<typeof native.lookup>) => {
      const entry = await native.lookup(...args); outstanding++; highWater = Math.max(highWater, outstanding); return entry;
    };
    if (key === "forget") return async (...args: Parameters<typeof native.forget>) => { outstanding -= args[1]; return native.forget(...args); };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const values = createCommandArguments(["-R", "755", "/tree"]);
  const result = await createChmodCommand().execute({ command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0);
  assert.equal(outstanding, 0);
  assert.ok(highWater < 8, `retained ${highWater} lookup references for a shallow tree`);
  assert.equal((await statFusePath(owner, `/tree/file-${files - 1}`)).mode! & 0o777, 0o755);
});

// Recorded GNU coreutils 9.5 behavior: only extra permissions trigger the
// leading-minus warning; -- disables it and -f does not suppress it.
for (const [args, initial, umask, expected, warning] of [
  [["-w"], 0o666, 0o022, 0o466, true],
  [["-f", "-w"], 0o666, 0o022, 0o466, true],
  [["-v", "-w"], 0o666, 0o022, 0o466, true],
  [["--", "-w"], 0o666, 0o022, 0o466, false],
  [["a-w"], 0o666, 0o022, 0o444, false],
  [["-w"], 0o666, 0, 0o444, false],
  [["-w"], 0o444, 0o022, 0o444, false],
  [["-022"], 0o666, 0o022, 0o644, false],
  [["-w,+x"], 0o666, 0o111, 0o444, false],
] as const) test(`chmod ${args.join(" ")} with mode ${initial.toString(8)} and umask ${umask.toString(8)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(7), { mode: initial });
  assert.deepEqual(await run([...args, "/file"], fs, umask), {
    exitCode: warning ? 1 : 0,
    stdout: args.some(arg => arg === "-v") ? "mode of '/file' changed from 0666 (rw-rw-rw-) to 0466 (r--rw-rw-)\n" : "",
    stderr: warning ? "chmod: '/file': new permissions are r--rw-rw-, not r--r--r--\n" : "",
  });
  assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, expected);
  assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(7));
});

test("chmod reports each recursive umask surprise after applying permissions", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree", { mode: 0o777 });
  await writeFuseFile(fs, "/tree/file", new Uint8Array(), { mode: 0o666 });
  assert.deepEqual(await run(["-R", "-w", "/tree"], fs, 0o022), {
    exitCode: 1, stdout: "",
    stderr: "chmod: '/tree/file': new permissions are r--rw-rw-, not r--r--r--\n"
      + "chmod: '/tree': new permissions are r-xrwxrwx, not r-xr-xr-x\n",
  });
  assert.equal((await statFusePath(fs, "/tree")).mode! & 0o7777, 0o577);
  assert.equal((await statFusePath(fs, "/tree/file")).mode! & 0o7777, 0o466);
});

test("sync chmod falls back before changing any operand when a warning is needed", () => {
  const modes = new Map([["/first", 0o600], ["/second", 0o666]]);
  assert.equal(evalSyncChmod(["-w", ...modes.keys()], 0o022, (path, change) => {
    modes.set(path, change({ type: "file", mode: modes.get(path)! }));
    return true;
  }), undefined);
  assert.deepEqual([...modes.values()], [0o600, 0o666]);
});

test("sync chmod keeps leading-minus modes that need no diagnostic", () => {
  for (const [args, umask, expected] of [
    [["--", "-w"], 0o022, 0o466],
    [["-w"], 0, 0o444],
    [["-w,+x"], 0o111, 0o444],
  ] as const) {
    let mode = 0o666;
    assert.equal(evalSyncChmod([...args, "/file"], umask, (_path, change) => {
      mode = change({ type: "file", mode });
      return true;
    }), "");
    assert.equal(mode, expected);
  }
});

// GNU coreutils 9.5 accepts unique long-option prefixes and consumes required
// option arguments before interpreting leading-minus mode strings.
for (const option of ["--preserve-ro", "--no-preserve-ro"]) test(`chmod accepts ${option}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(7), { mode: 0o777 });
  assert.deepEqual(await run([option, "-w", "/file"], fs), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o555);
  assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(7));
  let mode = 0o777;
  assert.equal(evalSyncChmod([option, "-w", "/file"], 0, (_path, change) => {
    mode = change({ type: "file", mode });
    return true;
  }), "");
  assert.equal(mode, 0o555);
});

test("chmod reference prefixes consume option-looking filenames", async () => {
  for (const reference of ["--reference", "--ref", "--refe"]) {
    for (const filename of ["-r", "-=rw", "-+x", "-,u+x", "--preserve-root", "--"]) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, `/${filename}`, Uint8Array.of(1), { mode: 0o640 });
      await writeFuseFile(fs, "/file", Uint8Array.of(7), { mode: 0o777 });
      assert.deepEqual(await run([reference, filename, "/file"], fs), { exitCode: 0, stdout: "", stderr: "" });
      assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o640);
      assert.equal((await statFusePath(fs, `/${filename}`)).mode! & 0o777, 0o640);
      assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(7));
      const modes = new Map([[filename, 0o640], ["/file", 0o777]]);
      assert.equal(evalSyncChmod([reference, filename, "/file"], 0, (path, change) => {
        assert.ok(modes.has(path), path);
        modes.set(path, change({ type: "file", mode: modes.get(path)! }));
        return true;
      }), "");
      assert.deepEqual([...modes.values()], [0o640, 0o640]);
    }
  }
});

test("chmod help follows root controls and minus modes without changing files", async () => {
  for (const preceding of [["--preserve-root"], ["--no-preserve-ro"], ["-r"], ["--ref", "-r"]]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(7), { mode: 0o777 });
    const expected = await run(["--help"], fs);
    assert.equal(expected.exitCode, 0);
    assert.ok(expected.stdout.startsWith("Usage: chmod "));
    assert.equal(expected.stderr, "");
    assert.deepEqual(await run([...preceding, "--help", "/file"], fs), expected);
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o777);
    assert.equal(evalSyncChmod([...preceding, "--help", "/file"], 0, () => assert.fail("help must not access files")), expected.stdout);
  }
});

test("chmod keeps root protection and rejects ambiguous or valued root flags", async () => {
  for (const controls of [["--no-preserve-ro", "--preserve-ro"], ["--preserve-ro", "--no-preserve-ro"]]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(7), { mode: 0o600 });
    const allowed = controls.at(-1) === "--no-preserve-ro";
    const result = await run(["-R", ...controls, "755", "/"], fs);
    assert.equal(result.exitCode, allowed ? 0 : 1);
    assert.equal(result.stdout, "");
    if (allowed) assert.equal(result.stderr, "");
    else assert.ok(result.stderr.includes("refusing recursive mode changes at virtual root"));
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, allowed ? 0o755 : 0o600);
  }
  for (const option of ["--re", "--no", "--preserve-ro=yes"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(7), { mode: 0o600 });
    const result = await run([option, "755", "/file"], fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(option.includes("=") ? "does not take an argument" : "ambiguous"), result.stderr);
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o600);
    let calls = 0;
    assert.equal(evalSyncChmod([option, "755", "/file"], 0, (_path, change) => {
      calls++;
      change({ type: "file", mode: 0o600 });
      return true;
    }), undefined);
    assert.equal(calls, 0);
  }
});

// Recorded GNU coreutils 9.5 modes from 0644 with umask 0022.
for (const [mode, expected] of [["-=rw", 0o644], ["-+x", 0o755], ["-,u+x", 0o744], ["-r", 0o200]] as const) {
  for (const delimiter of [[], ["--"]]) {
    const args = [...delimiter, mode, "/first", "/second"];
    test(`chmod accepts ${args.join(" ")}`, async () => {
      const fs = createMemoryFuseFileSystem();
      for (const path of ["/first", "/second"]) await writeFuseFile(fs, path, new Uint8Array(), { mode: 0o644 });
      assert.deepEqual(await run(args, fs, 0o022), { exitCode: 0, stdout: "", stderr: "" });
      for (const path of ["/first", "/second"]) assert.equal((await statFusePath(fs, path)).mode! & 0o7777, expected);
    });
    test(`sync chmod accepts ${args.join(" ")}`, () => {
      const modes = new Map([["/first", 0o644], ["/second", 0o644]]);
      assert.equal(evalSyncChmod(args, 0o022, (path, change) => {
        assert.ok(modes.has(path), path);
        modes.set(path, change({ type: "file", mode: modes.get(path)! }));
        return true;
      }), "");
      assert.deepEqual([...modes.values()], [expected, expected]);
    });
  }
}

test("chmod preserves invalid flag and mode diagnostics without changing files", async () => {
  for (const [arg, message] of [["-z", "invalid option"], ["-=z", "invalid mode"], ["-+z", "invalid mode"], ["-,z", "invalid mode"]] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array(), { mode: 0o644 });
    const result = await run([arg, "/file"], fs, 0o022);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(message), result.stderr);
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, 0o644);
    let calls = 0;
    assert.equal(evalSyncChmod([arg, "/file"], 0o022, () => { calls++; return true; }), undefined);
    assert.equal(calls, 0);
  }
});

test("chmod admits compound-mode arguments before parsing or changing files", async () => {
  for (const limits of [{ maxArgumentBytes: 7 }, { maxArguments: 1 }]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array(), { mode: 0o644 });
    fs.setattr = async () => assert.fail("rejected arguments must not call setattr");
    const result = await run(["-=z", "/file"], fs, 0o022, limits);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("metadata argument limit exceeded"), result.stderr);
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, 0o644);
  }
});

test("chmod applies mixed numeric clauses through the published mode compiler", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(7), { mode: 0o644 });
  await mkdirFusePath(fs, "/directory", { mode: 0o644 });
  assert.deepEqual(await run(["--", "+100,-010", "/file", "/directory"], fs, 0o022), {
    exitCode: 0, stdout: "", stderr: "",
  });
  for (const path of ["/file", "/directory"]) assert.equal((await statFusePath(fs, path)).mode! & 0o7777, 0o744);
  let mode = 0o644;
  assert.equal(evalSyncChmod(["=600,u+x", "/file"], 0o022, (_path, change) => {
    mode = change({ type: "file", mode });
    return true;
  }), "");
  assert.equal(mode, 0o700);
});
