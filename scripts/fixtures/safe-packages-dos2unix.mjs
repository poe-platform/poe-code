import { writeFuseFile, statFusePath, readFuseFile, readFuseDirectory } from '@poe-platform/safe-fs/core';
import { Shell, getCommandArguments, createCommandArguments, CommandArgumentIdentityError, FsError } from "@poe-platform/safe-bash";
import { createDos2unixCommand, createUnix2dosCommand, createDos2unixCommands, createLineEndingCommands, dos2unixCommands, lineEndingCommands } from "@poe-platform/safe-bash/commands/line-endings";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";

function assert(condition, message) { if (!condition) throw new Error(message); }

export async function verifyDos2unix(selected = "dos2unix") {
  const createSelectedCommand = selected === "dos2unix" ? createDos2unixCommand : createUnix2dosCommand;
  assert(createLineEndingCommands === createDos2unixCommands, "packed line-ending collection alias changed");
  assert(lineEndingCommands === dos2unixCommands, "packed line-ending plugin alias changed");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/\ufeffinput", Uint8Array.of(239, 187, 191, 65, 13, 10, 66, 10), { mode: 0o640 });
  await writeFuseFile(fs, "/script.sh", new TextEncoder().encode('dos2unix -q -b -k "$1"; unix2dos -q -b -n "$1" /output; dos2unix -q -b -O /output | unix2dos -b\n'));
  const before = await statFusePath(fs, "/\ufeffinput");
  const shell = new Shell({ fs: fs });
  shell.commands.register(createDos2unixCommand());
  shell.commands.register(createUnix2dosCommand());
  let inspected = 0;
  shell.use(async (context, next) => {
    if (context.command === "dos2unix" || context.command === "unix2dos") {
      getCommandArguments(context);
      inspected++;
    }
    return next();
  });
  try {
    const result = await shell.exec("sh /script.sh $'\\ufeffinput'");
    assert(result.exitCode === 0 && result.stderr === "" && JSON.stringify([...result.stdoutBytes]) === "[239,187,191,65,13,10,66,13,10]", "packed line-ending script or pipe differs: " + JSON.stringify(result));
    assert(inspected === 4, "line-ending command bypassed middleware");
    const after = await statFusePath(fs, "/\ufeffinput");
    assert(after.mode === before.mode && after.mtimeNs === before.mtimeNs / 1_000_000_000n * 1_000_000_000n, "line-ending file metadata changed");
    for (const byte of ["ff", "fe"]) {
      const invalid = await shell.exec(`${selected} $'\\x${byte}'`);
      assert(invalid.exitCode === 1 && invalid.stderr === `${selected}: arguments must be valid UTF-8 paths\n`, "line-ending command lost raw byte identity");
    }
    let duplicate;
    try { shell.commands.register(createSelectedCommand()); } catch (reason) { duplicate = reason; }
    assert(duplicate, "line-ending command ignored registration collision");
    const caller = new AbortController();
    caller.abort(false);
    const cancelled = await shell.exec(selected, { signal: caller.signal }).then(() => ({ ok: true }), reason => ({ reason }));
    assert(Object.hasOwn(cancelled, "reason") && cancelled.reason === false, "line-ending cancellation identity changed");
    const activeCaller = new AbortController();
    let inputRead = false;
    const stdin = (async function* () {
      yield new TextEncoder().encode("A\r\n");
      inputRead = true;
      activeCaller.abort(false);
      yield new TextEncoder().encode("B\r\n");
    })();
    const active = shell.exec(selected, { stdin, signal: activeCaller.signal })
      .then(() => ({ ok: true }), reason => ({ reason }));
    const activeCancelled = await active;
    assert(inputRead, "line-ending conversion did not start reading stdin");
    assert(Object.hasOwn(activeCancelled, "reason") && activeCancelled.reason === false, "active line-ending conversion lost cancellation identity");
    shell.commands.register(createSelectedCommand({ limits: { maxInputBytes: 1 } }), { replace: true });
    const limited = await shell.exec(selected, { stdin: "AB" });
    assert(limited.exitCode === 1 && limited.stderr === `${selected}: input bytes limit exceeded\n`, "line-ending command ignored explicit limits");
  } finally { await shell.dispose(); }

  const carrier = createCommandArguments([]);
  const context = { command: selected, args: carrier.args, argumentValues: carrier, fs: fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const mismatch = await createSelectedCommand().execute({ ...context, args: [] }).then(() => undefined, reason => reason);
  assert(mismatch instanceof CommandArgumentIdentityError, "private command duplicated argument error constructor");
  const failure = new FsError("EIO", { path: "/input" });
  const failed = await createSelectedCommand().execute({ ...context, stdin: { [Symbol.asyncIterator]() { throw failure; } } }).then(() => undefined, reason => reason);
  assert(failed === failure, "private command changed filesystem error identity");

  const boundedFs = createMemoryFuseFileSystem();
  const bounded = new Shell({ fs: boundedFs });
  bounded.commands.register(createSelectedCommand());
  await writeFuseFile(boundedFs, "/input", Uint8Array.of(65, 13, 10));
  try {
    const failure = await bounded.exec(`${selected} -q /input`, { limits: { maxOutputBytes: 1 } }).then(() => undefined, reason => reason);
    assert(failure?.name === "ShellLimitError", "private file writes bypassed the Shell output budget");
    assert(JSON.stringify([...await readFuseFile(boundedFs, "/input")]) === "[65,13,10]", "failed conversion published partial file");
    assert((await readFuseDirectory(boundedFs, "/")).length === 1, "failed conversion leaked staged file");
  } finally { await bounded.dispose(); }
}
