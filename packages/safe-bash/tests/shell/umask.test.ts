import { recordedNative } from "../helpers/recorded-native.js";
import { createDeviceFuseFileSystem, mkdirFusePath, openFuseFile, readFuseFile, resolveFuseParent, resolveFusePath, scopeFuseFileSystem, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import { agentCommands } from "../../src/index.js";
import { CommandRegistry, FsError } from "../../src/contracts/index.js";

import { createMountFuseFileSystem } from "@poe-code/safe-fs/core";

const encode = (value: string) => new TextEncoder().encode(value);

for (const flag of ["w", "a", "wx", "ax"] as const) {
  test(`creation mask supplies defaults and preserves explicit modes: ${flag}`, async context => {
    const backing = createMemoryFuseFileSystem();
    const core = scopeFuseFileSystem(backing, () => {}, new AbortController().signal, { creationMask: 0o077 });
    context.after(() => core.destroy());
    for (const mode of [undefined, 0o640, 0o755]) {
      const options = { flag, ...(mode === undefined ? {} : { mode }) };
      const path = `/file-${mode}`;
      await writeFuseFile(core, path, Uint8Array.of(1), options);
      assert.equal((await statFusePath(backing, path)).mode! & 0o777, mode ?? 0o600);
      assert.deepEqual(options, { flag, ...(mode === undefined ? {} : { mode }) });
      await setattrFusePath(backing, path, { mode: 0o644 });
      if (flag === "wx" || flag === "ax") {
        await assert.rejects(writeFuseFile(core, path, Uint8Array.of(2), options), { code: "EEXIST" });
        assert.deepEqual(await readFuseFile(backing, path), Uint8Array.of(1));
      } else {
        await writeFuseFile(core, path, Uint8Array.of(2), options);
        assert.deepEqual(await readFuseFile(backing, path), flag === "a" ? Uint8Array.of(1, 2) : Uint8Array.of(2));
      }
      assert.equal((await statFusePath(backing, path)).mode! & 0o777, 0o644);
    }
  });
}

for (const access of ["read", "write", "readwrite"] as const) {
  test(`noncreating ${access} handles preserve existing file modes`, async context => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", Uint8Array.of(1), { mode: 0o644 });
    const core = scopeFuseFileSystem(backing, () => {}, new AbortController().signal, { creationMask: 0o077 });
    context.after(() => core.destroy());
    const file = await openFuseFile(core, "/file", { flag: "r", access });
    assert.equal(file.attr.mode! & 0o777, 0o644);
    await file.release();
    assert.deepEqual(await readFuseFile(backing, "/file"), Uint8Array.of(1));
  });
}

for (const flag of ["w", "wx"] as const) {
  for (const row of [
    { path: "/new" }, { path: "/data/new" },
    { path: "/missing/new", error: "ENOENT" },
    { path: "/data/missing/new", error: "ENOENT" },
    { path: "/readonly/new", error: "EROFS" },
    { path: "/dev/null", ...(flag === "wx" ? { error: "EEXIST" } : {}) },
    { path: "/dev/null/child", error: "ENOTDIR" },
  ]) {
    test(`scoped creation retains mount and device authority: ${flag}/${row.path}`, async context => {
      const backing = createMemoryFuseFileSystem();
      const data = createMemoryFuseFileSystem();
      const mounted = createMountFuseFileSystem([
        { path: "/", core: backing, readOnly: false },
        { path: "/data", core: data, readOnly: false },
        { path: "/readonly", core: createMemoryFuseFileSystem(), readOnly: true },
      ]);
      const devices = createDeviceFuseFileSystem(mounted);
      const core = scopeFuseFileSystem(devices, () => {}, new AbortController().signal, { creationMask: 0o077 });
      context.after(async () => { await core.destroy(); await devices.destroy(); await mounted.destroy(); });
      if (row.error) await assert.rejects(writeFuseFile(core, row.path, Uint8Array.of(1), { flag }), { code: row.error });
      else {
        await writeFuseFile(core, row.path, Uint8Array.of(1), { flag });
        assert.deepEqual(await readFuseFile(core, row.path, { maxBytes: 16 }), row.path === "/dev/null" ? new Uint8Array() : Uint8Array.of(1));
        if (row.path !== "/dev/null") {
          const file = await openFuseFile(core, row.path, { flag: "r" });
          assert.equal(file.attr.mode! & 0o777, 0o600);
          await file.release();
        }
      }
    });
  }
}

for (const flag of ["r", "w", "wx"] as const) {
  test(`scoped ${flag} acquisition preserves failures and falsey cancellation`, async () => {
    for (const reason of [new FsError("EACCES"), null, false, 0, "", Number.NaN]) {
      for (const preAbort of [false, true]) {
        const backing = createMemoryFuseFileSystem();
        const controller = new AbortController();
        if (preAbort) controller.abort(reason);
        let creates = 0;
        const host: FuseFileSystem = { ...backing,
          async lookup() {
            assert.equal(preAbort, false, "pre-abort must not reach the backend");
            if (reason instanceof FsError) throw reason;
            controller.abort(reason);
            throw reason;
          },
          async create() { creates++; throw new Error("refused lookup cannot create"); },
        };
        const core = scopeFuseFileSystem(host, () => {}, controller.signal, { creationMask: 0o077 });
        try { await assert.rejects(openFuseFile(core, "/new", { flag, signal: controller.signal }), error => !preAbort && reason instanceof FsError
          ? error instanceof FsError && error.code === reason.code && error.syscall === reason.syscall && error.path === "/new" && error.cause === reason
          : Object.is(error, reason)); }
        finally { await core.destroy(); }
        assert.equal(creates, 0);
        await assert.rejects(statFusePath(backing, "/new"), { code: "ENOENT" });
      }
    }
  });
}

for (const mode of [0o755, 0o711]) for (const symlink of [false, true]) {
  test(`recursive mkdir preserves existing modes: ${mode.toString(8)}/${symlink}`, async context => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/existing", { mode });
    if (symlink) await symlinkFusePath(backing, "/existing", "/alias");
    const core = scopeFuseFileSystem(backing, () => {}, new AbortController().signal, { creationMask: 0o077 });
    context.after(() => core.destroy());
    await mkdirFusePath(core, symlink ? "/alias" : "/existing", { recursive: true, mode: 0o700 });
    assert.equal((await statFusePath(backing, "/existing")).mode! & 0o777, mode);
    await mkdirFusePath(core, "/new/child", { recursive: true, mode: 0o700 });
    assert.equal((await statFusePath(backing, "/new/child")).mode! & 0o777, 0o700);
    await mkdirFusePath(core, "/explicit", { mode: 0o755 });
    assert.equal((await statFusePath(backing, "/explicit")).mode! & 0o777, 0o755);
  });
}

test("recursive mkdir only treats typed ENOENT as absence", async context => {
  const backing = createMemoryFuseFileSystem();
  for (const reason of [new FsError("EACCES"), { code: "ENOENT" }]) {
    let creates = 0;
    const core = scopeFuseFileSystem({ ...backing,
      async lookup() { throw reason; },
      async mkdir() { creates++; throw new Error("refused lookup cannot create"); },
    }, () => {}, new AbortController().signal, { creationMask: 0o077 });
    context.after(() => core.destroy());
    await assert.rejects(mkdirFusePath(core, "/blocked", { recursive: true, mode: 0o700 }), error => reason instanceof FsError ? error instanceof FsError && error.code === reason.code : error === reason);
    assert.equal(creates, 0);
  }
});

test("recursive mkdir preserves falsey cancellation after a successful lookup", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/existing", { mode: 0o711 });
  for (const reason of [null, false, 0, "", Number.NaN]) {
    const controller = new AbortController();
    const host = backing;
    let creates = 0;
    const core = scopeFuseFileSystem({ ...host,
      async lookup(...args) {
        const entry = await host.lookup(...args);
        controller.abort(reason);
        return entry;
      },
      async mkdir() { creates++; throw new Error("cancelled lookup cannot create"); },
    }, () => {}, controller.signal, { creationMask: 0o077 });
    try {
      await assert.rejects(mkdirFusePath(core, "/existing", { recursive: true, mode: 0o700 }), error => Object.is(error, reason));
    } finally { await core.destroy(); }
    assert.equal(creates, 0);
    assert.equal((await statFusePath(backing, "/existing")).mode! & 0o777, 0o711);
  }
});

test("creation scopes retain final-symlink acquisition policy without changing existing modes", async context => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1), { mode: 0o644 });
  await symlinkFusePath(backing, "file", "/alias");
  const core = scopeFuseFileSystem(backing, () => {}, new AbortController().signal, { creationMask: 0o077 });
  context.after(() => core.destroy());
  await assert.rejects(openFuseFile(core, "/alias", { flag: "w", noFollow: true }), { code: "ELOOP" });
  await assert.rejects(openFuseFile(core, "/alias", { flag: "wx" }), { code: "EEXIST" });
  assert.deepEqual(await readFuseFile(backing, "/file"), Uint8Array.of(1));
  await writeFuseFile(core, "/alias", Uint8Array.of(2));
  assert.deepEqual(await readFuseFile(backing, "/file"), Uint8Array.of(2));
  assert.equal((await statFusePath(backing, "/file")).mode! & 0o777, 0o644);
});

test("nested creation scopes preserve revision authority and caller cancellation", async context => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1));
  const outer = scopeFuseFileSystem(backing, () => {}, new AbortController().signal, { creationMask: 0o022 });
  const inner = scopeFuseFileSystem(outer, () => {}, new AbortController().signal, { creationMask: 0o077 });
  context.after(async () => { await inner.destroy(); await outer.destroy(); });
  const before = await resolveFusePath(inner, "/file");
  const updated = await inner.publish!(inner.root, encode("file"), (async function* () { yield Uint8Array.of(2); })(),
    { expected: before.attr.revision!, mode: before.attr.mode! & 0o7777 });
  await inner.forget(updated.ino, 1);
  await before.forget();
  assert.deepEqual(await readFuseFile(backing, "/file"), Uint8Array.of(2));
  await assert.rejects(inner.publish!(inner.root, encode("file"), (async function* () { yield Uint8Array.of(3); })(),
    { expected: before.attr.revision! }), { code: "EAGAIN" });
  for (const reason of [null, false, 0, "", NaN]) {
    const controller = new AbortController();
    controller.abort(reason);
    await assert.rejects(inner.getattr(inner.root, undefined, { signal: controller.signal }), error => Object.is(error, reason));
  }
});



test("umask masks new files, directories and redirects without changing existing modes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands());
  const result = await shell.exec("umask 077; touch file; mkdir dir; echo hi >redirect; echo hi >>append; umask");
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0077\n");
  for (const path of ["/file", "/redirect", "/append"]) assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o600);
  assert.equal((await statFusePath(fs, "/dir")).mode! & 0o777, 0o700);
  await setattrFusePath(fs, "/file", { mode: 0o644 });
  await shell.exec("umask 077; echo changed >file");
  assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o644);
});

test("umask is inherited by children and isolated between executions", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const result = await shell.exec("umask 077; (umask; umask 022); umask; sh -c 'umask'; echo \"$(umask)\"");
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0077\n0077\n0077\n0077\n");
  assert.equal((await shell.exec("umask")).stdout, "0022\n");
});

test("umask supports symbolic modes and reusable output, and rejects invalid input", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const result = await shell.exec("umask 077; umask -S; umask -p; umask u=rwx,g=rx,o=; umask");
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "u=rwx,g=,o=\numask 0077\n0027\n");
  assert.equal((await shell.exec("umask 088")).exitCode, 1);
  assert.equal((await shell.exec("umask 077; umask -pS")).stdout, "umask -S u=rwx,g=,o=\n");
});

for (const [commands, mask, fileMode, directoryMode] of [
  ["umask g=u,o=g", "0007", 0o660, 0o770],
  ["umask g=u; umask o=g", "0000", 0o666, 0o777],
] as const) {
  test(`umask copies permissions from the start of each invocation: ${commands}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: fs }).use(agentCommands());
    const result = await shell.exec(`umask 077; ${commands}; echo status:$?; umask; : > f; mkdir d`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `status:0\n${mask}\n`);
    assert.equal((await statFusePath(fs, "/f")).mode! & 0o777, fileMode);
    assert.equal((await statFusePath(fs, "/d")).mode! & 0o777, directoryMode);
  });
}

test("literal command invocation inherits the mask without affecting concurrent executions", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  commands.register({ name: "child", async execute(context) {
    return context.invoke!("sh", ["-c", "touch child-file; umask 022"]);
  } });
  const shell = new Shell({ fs: fs, commands }).use(agentCommands());
  const results = await Promise.all([
    shell.exec("umask 077; child; touch private-file; umask"),
    shell.exec("umask 002; touch shared-file; umask"),
  ]);
  assert.deepEqual(results.map(result => result.stderr), ["", ""]);
  assert.deepEqual(results.map(result => result.stdout), ["0077\n", "0002\n"]);
  for (const path of ["/child-file", "/private-file"]) assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o600);
  assert.equal((await statFusePath(fs, "/shared-file")).mode! & 0o777, 0o664);
});

test("umask controls new files, directories and redirections without changing existing modes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/existing", new Uint8Array(), { mode: 0o640 });
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec("umask 077; umask; touch created; mkdir directory; echo data > redirected; echo more >> appended; echo replace > existing; stat -c %a created directory redirected appended existing");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "0077\n600\n700\n600\n600\n640\n");
  } finally { await shell.dispose(); }
});

test("umask is inherited by children and reset between concurrent invocations", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec("umask 077; (umask 027; umask); echo $(umask); bash -c 'umask; umask 002'; umask; umask 002 | cat; umask; f() { umask 007; }; f; umask");
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "0027\n0077\n0077\n0077\n0077\n0007\n");
    const results = await Promise.all([shell.exec("umask 077; touch private; umask"), shell.exec("umask; touch normal")]);
    assert.deepEqual(results.map(result => result.stdout), ["0077\n", "0022\n"]);
    assert.deepEqual(results.map(result => result.stderr), ["", ""]);
    assert.equal((await statFusePath(fs, "/private")).mode! & 0o777, 0o600);
    assert.equal((await statFusePath(fs, "/normal")).mode! & 0o777, 0o644);
  } finally { await shell.dispose(); }
});

test("umask supports symbolic forms and printable output; invalid masks preserve state", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  try {
    const result = await shell.exec("umask 077; umask -S; umask -p; umask u=rwx,g=rx,o=; umask; umask g+w,o+r; umask; umask 089; echo $?; umask");
    assert.equal(result.stdout, "u=rwx,g=,o=\numask 0077\n0027\n0003\n1\n0003\n");
    assert.match(result.stderr, /umask:/u);
    assert.equal((await shell.exec("type umask")).stdout, "umask is a shell builtin\n");
    assert.equal((await shell.exec("umask -z")).exitCode, 2);
  } finally { await shell.dispose(); }
});

// Expected conditional-execute results were verified with GNU Bash 5.3.
for (const row of [
  { initial: "077", mask: "0066", file: 0o600, directory: 0o711 },
  { initial: "777", mask: "0777", file: 0o000, directory: 0o000 },
]) {
  test(`umask a+X accepts conditional execute with initial mask ${row.initial}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: fs }).use(agentCommands());
    try {
      const result = await shell.exec(`umask ${row.initial}; umask a+X; echo status:$?; umask; : > f; mkdir d`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `status:0\n${row.mask}\n`);
      assert.equal((await statFusePath(fs, "/f")).mode! & 0o777, row.file);
      assert.equal((await statFusePath(fs, "/d")).mode! & 0o777, row.directory);
    } finally { await shell.dispose(); }
  });
}

test("umask conditional execute uses permissions before the entire symbolic expression", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  try {
    for (const [initial, operand, expected] of [
      ["077", "a-X", "0177"],
      ["077", "a=X", "0666"],
      ["111", "a+X", "0111"],
      ["111", "a=X", "0777"],
      ["776", "u+X", "0676"],
      ["077", "u-x,g+X", "0167"],
      ["777", "u+x,g+X", "0677"],
      ["077", "u-x+X", "0077"],
      ["777", "u+x+X", "0677"],
      ["777", "a+x", "0666"],
    ]) {
      const source = `umask ${initial}; umask ${operand}; status=$?; umask; exit "$status"`;
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0, source);
      assert.equal(result.stderr, "", source);
      assert.equal(result.stdout, `${expected}\n`, source);
    }
  } finally { await shell.dispose(); }
});

// Special-bit operands are accepted by GNU Bash 5.3, unlike Bash 5.2.
for (const row of [
  { operand: "a+s", mask: "0077", file: 0o600, directory: 0o700 },
  { operand: "g+t", mask: "0077", file: 0o600, directory: 0o700 },
  { operand: "a-st", mask: "0077", file: 0o600, directory: 0o700 },
  { operand: "a=st", mask: "0777", file: 0o000, directory: 0o000 },
  { operand: "g=st", mask: "0077", file: 0o600, directory: 0o700 },
  { operand: "a+rwst", mask: "0011", file: 0o666, directory: 0o766 },
  { operand: "u=rwxs,g=rt,o=t", mask: "0037", file: 0o640, directory: 0o740 },
  { operand: "u-st+rx,g+st+r,o=st", mask: "0037", file: 0o640, directory: 0o740 },
]) {
  test(`umask accepts symbolic special bits in ${row.operand} under errexit`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: fs }).use(agentCommands());
    try {
      const result = await shell.exec(`set -e; umask 077; umask ${row.operand}; echo status:$?; umask; : > f; mkdir d`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `status:0\n${row.mask}\n`);
      assert.equal((await statFusePath(fs, "/f")).mode! & 0o7777, row.file);
      assert.equal((await statFusePath(fs, "/d")).mode! & 0o7777, row.directory);
    } finally { await shell.dispose(); }
  });
}

test("umask rejects invalid permissions after special bits without changing the mask", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  try {
    const result = await shell.exec('umask 077; umask a+r,a+stq; status=$?; umask; exit "$status"');
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "0077\n");
    assert.equal(result.stderr, "umask: a+r,a+stq: invalid mode\n");
  } finally { await shell.dispose(); }
});

test("umask output and symbolic operations agree with Bash", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  try {
    for (const source of [
      "umask 022; umask; umask -S; umask -p; umask -pS",
      "umask 077; umask -S 027; umask; umask -pS 002",
      "umask 027; umask g=rwx,o=; umask; umask u-x,g+w,o=r; umask",
      "umask 022; umask 10000; umask; umask a=rw; umask; umask -- 002; umask",
      "umask 022; umask u=,g=,o=; umask; umask a+r,a-w,a+x; umask",
    ]) {
      const native = recordedNative(import.meta.url, 0, "bash", ["--noprofile", "--norc", "-c", source], { encoding: "utf8" });
      assert.ifError(native.error);
      const result = await shell.exec(source);
      assert.equal(result.stdout, native.stdout, source);
      const nativeDiagnostic = native.stderr.split("\n").map(line => line.startsWith("bash: line 0: ") || line.startsWith("bash: line 1: ") ? line.slice("bash: line 0: ".length) : line).join("\n");
      assert.equal(result.stderr, nativeDiagnostic, source);
      assert.equal(result.exitCode, native.status, source);
    }
  } finally { await shell.dispose(); }
});

for (const row of [
  { operand: "0000", mask: "0000", status: 0 },
  { operand: "0777", mask: "0777", status: 0 },
  { operand: "000777", mask: "0777", status: 0 },
  { operand: "000000000000000000000000000000000000000000000000000000000000777", mask: "0777", status: 0 },
  { operand: "1000", mask: "0022", status: 1 },
  { operand: "1777", mask: "0022", status: 1 },
  { operand: "7777", mask: "0022", status: 1 },
  { operand: "0001000", mask: "0022", status: 1 },
  { operand: "10000", mask: "0022", status: 1 },
  { operand: "17777", mask: "0022", status: 1 },
  { operand: "888", mask: "0022", status: 1 },
  { operand: "777777777777777777777777777777777777777777777777777777777777777", mask: "0022", status: 1 },
]) {
  test(`numeric umask ${row.operand} enforces the permission-bit range and preserves prior state`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    try {
      const result = await shell.exec(`umask 022; umask ${row.operand}; status=$?; umask; exit "$status"`);
      assert.equal(result.exitCode, row.status);
      assert.equal(result.stdout, `${row.mask}\n`);
      assert.equal(result.stderr, row.status === 0 ? "" : `umask: ${row.operand}: octal number out of range\n`);
    } finally { await shell.dispose(); }
  });
}

test("nested SDK invocations inherit masks without changing the caller", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands());
  shell.commands.register({ name: "child", async execute(context) {
    assert.ok(context.invoke);
    await context.invoke("touch", ["nested"]);
    return context.invoke("umask", ["002"]);
  } });
  try {
    const result = await shell.exec("umask 077; child; umask");
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "0077\n");
    assert.equal((await statFusePath(fs, "/nested")).mode! & 0o777, 0o600);
  } finally { await shell.dispose(); }
});


for (const [operand, mask, fileMode, directoryMode] of [
  ["g=uo", "0077", 0o600, 0o700],
  ["g=ou", "0007", 0o660, 0o770],
  ["g=o", "0077", 0o600, 0o700],
  ["g=u", "0007", 0o660, 0o770],
  ["g=ruo", "0077", 0o600, 0o700],
  ["g=our", "0007", 0o660, 0o770],
  ["g=or", "0037", 0o640, 0o740],
  ["g=ro", "0077", 0o600, 0o700],
  ["g+uo", "0077", 0o600, 0o700],
  ["g+ou", "0007", 0o660, 0o770],
] as const) {
  test(`umask uses the last permission copy source: ${operand}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: fs }).use(agentCommands());
    try {
      const result = await shell.exec(`umask 077; umask ${operand}; echo status:$?; umask; : > f; mkdir d`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `status:0\n${mask}\n`);
      assert.equal((await statFusePath(fs, "/f")).mode! & 0o777, fileMode);
      assert.equal((await statFusePath(fs, "/d")).mode! & 0o777, directoryMode);
    } finally { await shell.dispose(); }
  });
}

test("umask retains symbolic permission copies and multiple operations", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  try {
    const result = await shell.exec("umask 027; umask u=g,g=o,o=u; umask; umask u+rw-w+rx,g=r; umask");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "0270\n0230\n");
  } finally { await shell.dispose(); }
});

test("chmod, mktemp, truncate, and mkdir -m honor shell umask and symbolic modes", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    const r1 = await shell.exec("mkdir -m u=rwx,go=rx symdir && stat -c %a symdir");
    assert.equal(r1.exitCode, 0, r1.stderr);
    assert.equal(r1.stdout, "755\n");

    const r2 = await shell.exec('mkdir -p -m 0700 p/q/r && stat -c "%n:%a" p p/q p/q/r');
    assert.equal(r2.exitCode, 0, r2.stderr);
    assert.equal(r2.stdout, "p:755\np/q:755\np/q/r:700\n");

    const r3 = await shell.exec("umask 0077; touch f1; chmod +x f1; stat -c %a f1");
    assert.equal(r3.exitCode, 0, r3.stderr);
    assert.equal(r3.stdout, "700\n");

    const r4 = await shell.exec("umask 0000; touch f2; chmod =rw f2; stat -c %a f2");
    assert.equal(r4.exitCode, 0, r4.stderr);
    assert.equal(r4.stdout, "666\n");

    const r5 = await shell.exec('umask 0177; d=$(mktemp -d /work/tmp.XXXXXX); stat -c %a "$d"');
    assert.equal(r5.exitCode, 0, r5.stderr);
    assert.equal(r5.stdout, "600\n");

    const r6 = await shell.exec("umask 0077; truncate -s 0 t1; stat -c %a t1");
    assert.equal(r6.exitCode, 0, r6.stderr);
    assert.equal(r6.stdout, "600\n");
  } finally {
    await shell.dispose();
  }
});


for (const mask of [0o077, 0o027, 0o002]) {
  test(`conditional publication applies default mask ${mask.toString(8)} and preserves explicit modes`, async context => {
    const backing = createMemoryFuseFileSystem();
    const core = scopeFuseFileSystem(backing, () => {}, new AbortController().signal, { creationMask: mask });
    context.after(() => core.destroy());
    const created = await core.publish!(core.root, encode("new"), (async function* () { yield Uint8Array.of(1); })(), { expected: null });
    assert.equal(created.attr.mode! & 0o777, 0o666 & ~mask);
    await core.forget(created.ino, 1);
    await setattrFusePath(backing, "/new", { mode: 0o640 });
    const existing = await core.lookup(core.root, encode("new"));
    const updated = await core.publish!(core.root, encode("new"), (async function* () { yield Uint8Array.of(2); })(),
      { expected: existing.attr.revision!, mode: existing.attr.mode! & 0o7777 });
    await core.forget(updated.ino, 1);
    await core.forget(existing.ino, 1);
    assert.equal((await statFusePath(backing, "/new")).mode! & 0o777, 0o640);
    assert.deepEqual(await readFuseFile(backing, "/new"), Uint8Array.of(2));
    await assert.rejects(core.publish!(core.root, encode("new"), (async function* () { yield Uint8Array.of(3); })(),
      { expected: existing.attr.revision! }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(backing, "/new"), Uint8Array.of(2));
    const explicit = await core.publish!(core.root, encode("explicit"), (async function* () { yield Uint8Array.of(1); })(),
      { expected: null, mode: 0o644 });
    assert.equal(explicit.attr.mode! & 0o777, 0o644);
    await core.forget(explicit.ino, 1);
  });
}

test("custom commands apply shell umask to conditional publication on mounted filesystems", async context => {
  const backing = createMemoryFuseFileSystem();
  const mounted = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/data", core: backing, readOnly: false },
  ]);
  const shell = new Shell({ fs: mounted });
  context.after(async () => { await shell.dispose(); await mounted.destroy(); });
  shell.commands.register({ name: "conditional-writer", async execute(command) {
    const parent = await resolveFuseParent(command.fs, "/data/new");
    try {
      const file = await command.fs.publish!(parent.ino, parent.name, (async function* () { yield Uint8Array.of(1); })(), { expected: null });
      await command.fs.forget(file.ino, 1);
    } finally { await parent.forget(); }
    return { exitCode: 0 };
  } });
  const result = await shell.exec("umask 077; conditional-writer");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(backing, "/new")).mode! & 0o777, 0o600);
});
