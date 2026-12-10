import { readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { truncateCommand } from "../../src/commands/truncate.js";
import { FsError } from "../../src/contracts/index.js";
import type { FuseAttributes } from "@poe-code/safe-fs/contracts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}

async function fixture(options: Parameters<typeof truncateCommand>[0] = {}) {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/target", new TextEncoder().encode("abcd"));
  const backend = { ...memory }, calls: FuseAttributes[] = [], modes: (number | undefined)[] = [];
  const create = backend.create!, setattr = backend.setattr!;
  backend.create = async (...args) => { modes.push(args[2].mode); return create(...args); };
  backend.setattr = async (...args) => { calls.push(args[1]); return setattr(...args); };
  const shell = new Shell({ fs: backend, cwd: "/" });
  shell.register(truncateCommand(options));
  return { memory, backend, calls, modes, shell };
}

for (const [umask, expected] of [
  [undefined, [0o600, 0o664]], [0o027, [0o640, 0o640]], [0, [0o666, 0o666]],
] as const) test(`native resize creation masks: configured ${umask ?? "omitted"}`, async () => {
  const { modes, shell } = await fixture(umask === undefined ? {} : { umask });
  try {
    const result = await shell.exec("umask 0077; truncate -s0 /first; umask 0002; truncate -s0 /second");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(modes, expected);
  } finally { await shell.dispose(); }
});

for (const [argument, size] of [
  ["7", 7n], ["+3", 7n], ["-9223372036854775808", 0n],
  ["<5", 4n], [">8", 8n], ["/4", 4n], ["%4", 4n],
] as const) test(`native resize resolves ${argument} against retained metadata`, async () => {
  const { calls, shell } = await fixture();
  try {
    const result = await shell.exec(`truncate -s '${argument}' /target`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(calls, [{ size }]);
  } finally { await shell.dispose(); }
});

test("native resize applies one reference snapshot and exact block sizes", async () => {
  const { memory, calls, shell } = await fixture();
  await writeFuseFile(memory, "/reference", new TextEncoder().encode("1234567"));
  try {
    const result = await shell.exec("truncate -o -r /reference -s +2 /first /second");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(calls, [{size: 131079n}, {size: 131079n}]);
  } finally { await shell.dispose(); }
});

test("native no-create suppresses missing targets but reports other failures", async () => {
  const { memory, backend, shell } = await fixture();
  await writeFuseFile(memory, "/denied", new Uint8Array());
  backend.setattr = async () => { throw new FsError("EACCES"); };
  try {
    assert.equal((await shell.exec("truncate -c -s 0 /missing")).exitCode, 0);
    assert.equal((await shell.exec("truncate -c -s 0 /denied")).exitCode, 1);
  } finally { await shell.dispose(); }
});

test("native resize keeps retained inode authority after replacement", async () => {
  const { memory, backend, shell } = await fixture();
  const setattr = backend.setattr!;
  backend.setattr = async (...args) => {
    await renameFusePath(memory, "/target", "/original");
    await writeFuseFile(memory, "/target", new TextEncoder().encode("replacement"));
    return setattr(...args);
  };
  try {
    assert.equal((await shell.exec("truncate -s 2 /target")).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/target")), "replacement");
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/original")), "ab");
  } finally { await shell.dispose(); }
});

test("native resize refuses a missing mutation method before creation", async () => {
  const memory = createMemoryFuseFileSystem(), backend = { ...memory };
  delete backend.setattr;
  const shell = new Shell({fs: backend}).register(truncateCommand());
  try {
    assert.equal((await shell.exec("truncate -s 3 /file")).exitCode, 1);
    await assert.rejects(statFusePath(memory, "/file"), {code: "ENOENT"});
  } finally { await shell.dispose(); }
});

test("cancellation awaits the admitted native mutation before shell settlement", async () => {
  const { backend, shell } = await fixture(), controller = new AbortController();
  const started = deferred(), release = deferred();
  let observed: AbortSignal | undefined, settled = false;
  backend.setattr = async (_inode, _changes, _handle, options) => {
    observed = options?.signal; started.resolve(); await release.promise;
    options?.signal?.throwIfAborted();
    throw new Error("mutation was not cancelled");
  };
  const result = shell.exec("truncate -s 3 /target", {signal: controller.signal});
  void result.then(() => {settled = true;}, () => {settled = true;});
  await started.promise;
  const reason = new Error("cancel native resize"); controller.abort(reason);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(observed?.aborted, true); assert.equal(settled, false);
  release.resolve();
  await assert.rejects(result, error => error === reason);
  await shell.dispose();
});
