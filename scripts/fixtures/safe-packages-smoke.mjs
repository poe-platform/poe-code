import { mkdirFusePath } from '@poe-platform/safe-fs/core';
import { writeFuseFile, readFuseFile } from '@poe-platform/safe-fs/core';
import { verification as docxVerification } from "./safe-packages-docx.mjs";
await docxVerification;
import { verification as fileVerification } from "./safe-packages-file.mjs";
await fileVerification;
import { verification as hexdumpVerification } from "./safe-packages-hexdump.mjs";
await hexdumpVerification;
import { verification as treeVerification } from "./safe-packages-tree.mjs";
await treeVerification;
import { verification as duVerification } from "./safe-packages-du.mjs";
await duVerification;
import "./safe-packages-timeout.mjs";
import { verification as findVerification } from "./safe-packages-find.mjs";
await findVerification;
import "./safe-packages-truncate.mjs";
import { verifyCmp } from "./safe-packages-cmp.mjs";
await verifyCmp();
assert.throws(() => import.meta.resolve("safe-bash-command-cmp"), { code: "ERR_MODULE_NOT_FOUND" });
import "./safe-packages-bzip2.mjs";
import { verification as zstdVerification } from "./safe-packages-zstd.mjs";
await zstdVerification;
import { verifyCp } from "./safe-packages-cp.mjs";
await verifyCp();
assert.throws(() => import.meta.resolve("safe-bash-command-cp"), { code: "ERR_MODULE_NOT_FOUND" });
import "./safe-packages-patch.mjs";
import { verification as gzipVerification } from "./safe-packages-gzip.mjs";
await gzipVerification;
import "./safe-packages-apply-patch.mjs";
import { verification as xqVerification } from "./safe-packages-xq.mjs";
await xqVerification;
for (const name of ["safe-bash-command-gzip", "safe-bash-compression-engine", "safe-bash-command-xq", "safe-bash-command-jq", "safe-bash-xml-engine", "safe-bash-query-engine"]) {
  assert.throws(() => import.meta.resolve(name), { code: "ERR_MODULE_NOT_FOUND" });
}
import { verification as numfmtVerification } from "./safe-packages-numfmt.mjs";
await numfmtVerification;
import "./safe-packages-column.mjs";
import "./safe-packages-xan.mjs";
import "./safe-packages-wget.mjs";
import "./safe-packages-rg.mjs";
import "./safe-packages-node.mjs";
import "./safe-packages-python.mjs";
import "./safe-packages-zip.mjs";
import "./safe-packages-grep.mjs";
import { verification as tarVerification } from "./safe-packages-tar.mjs";
await tarVerification;
import "./safe-packages-awk.mjs";
import "./safe-packages-sed-legacy.mjs";
import "./safe-packages-jq.mjs";
import "./safe-packages-shell.mjs";
import { verification as selectedSpreadsheetVerification } from "./safe-packages-ssconvert-scoped.mjs";
await selectedSpreadsheetVerification;
import "./safe-packages-command-errors.mjs";
import "./safe-packages-pandoc.mjs";
import "./safe-packages-command-exports.mjs";
import { createGitCommand, createGitCommands, gitCommands } from "@poe-platform/safe-bash";
import "./safe-packages-xmllint.mjs";
import { verifyFfmpeg } from "./safe-packages-ffmpeg.mjs";
await verifyFfmpeg();
import "./safe-packages-yq.mjs";
import "./safe-packages-fmt.mjs";
import "./safe-packages-unrtf.mjs";
import "./safe-packages-htmlq.mjs";
import "./safe-packages-fold.mjs";
import { verification as xzVerification } from "./safe-packages-xz.mjs";
await xzVerification;
import assert from "node:assert/strict";
import { verification as privateCommandVerification } from "./safe-packages-private-command.mjs";
await privateCommandVerification;
import "./safe-packages-atomic.mjs";
import "./safe-packages-diff3.mjs";
import "./safe-packages-mkdir.mjs";
import { posixPath as contractPath } from "@poe-platform/safe-bash/contracts";
import { posixPath as indexedPath } from "@poe-platform/safe-bash/contracts/index";
import { posixPath as directPath } from "@poe-platform/safe-bash/contracts/path";
import { checksumWorkflows, defaultEntry, expectedAgentCommandNames, nullDeviceWorkflows, runNestedCommands, verifyCmpCommands, verifyFmtCommands, verifyShufCommands, verifyNumfmtCommands, verifyTruncateCommands, verifyZipCommands, verifyCsplitCommands, verifyPrCommands, verifyTsortCommands, verifyFactorCommands, verifyGetoptCommands, verifyHexdumpCommands, verifyMdqCommands, verifyNullDeviceView } from "./safe-packages-mixed-entry-runtime.mjs";
import * as nodeEntry from "@poe-platform/safe-bash/node";
import { createNodeRegexProvider } from "@poe-platform/safe-bash/node";
import "./safe-packages-realms.mjs";
import "./safe-packages-retained.mjs";
import "./safe-packages-date.mjs";
import "./safe-packages-object.mjs";
import "./safe-packages-indexed.mjs";
import "./safe-packages-named.mjs";
import "./safe-packages-named-mutations.mjs";
import "./safe-packages-console-override.mjs";
import "./safe-packages-callback-phases.mjs";
import "./safe-packages-curl-output.mjs";
import "./safe-packages-response-body-mode.mjs";
import { Budget, run, admitNativePromiseProperties, makeFsModule } from "@poe-platform/safe-js";
import { admitNativePromiseProperties as admitCoreProperties } from "@poe-platform/safe-js/core";
import { FsError, createDeviceFuseFileSystem, createMemoryFuseFileSystem, createReadOnlyFuseFileSystem } from "@poe-platform/safe-fs";
import { posixPath as corePosixPath } from "@poe-platform/safe-fs/core";
import { FsError as CompatibilityFsError } from "@poe-platform/safe-js/fs";
import { FsError as CoreFsError } from "@poe-platform/safe-js/fs/core";
import { FsError as NodeFsError } from "@poe-platform/safe-js/fs/node";
import { Shell, agentCommands, createAgentCommands, FsError as ShellFsError, createMountFuseFileSystem, posixPath, createBoundedRegexProvider } from "@poe-platform/safe-bash";

assert.equal(FsError, ShellFsError);
assert.equal(createGitCommand().name, "git");
assert.ok(createGitCommands().some(command => command.name === "git"));
const registeredGit = new nodeEntry.CommandRegistry();
gitCommands().setup({ commands: registeredGit });
assert.deepEqual(registeredGit.list().map(command => command.name), createGitCommands().map(command => command.name));
assert.equal(FsError, CompatibilityFsError);
assert.equal(FsError, CoreFsError);
assert.equal(FsError, NodeFsError);
assert.equal(admitNativePromiseProperties, admitCoreProperties);
const promiseKey = Symbol("kResourceStore");
const importedPromise = Promise.resolve(promiseKey);
Object.defineProperty(importedPromise, promiseKey, { value: promiseKey });
admitNativePromiseProperties(importedPromise, [promiseKey]);
const promiseResult = await run("const keys = Object.getOwnPropertySymbols(input); return [keys.length, input[keys[0]] === keys[0], await input === keys[0]]", { bindings: { input: importedPromise } });
assert.equal(promiseResult.ok, true);
assert.deepEqual(promiseResult.returnValue, [1, true, true]);
await verifyNullDeviceView({ createMemoryFuseFileSystem, createDeviceFuseFileSystem });
for (const paths of [posixPath, nodeEntry.posixPath, contractPath, indexedPath, directPath]) {
  assert.equal(paths, corePosixPath);
  assert.equal(paths.join("/a", "..", "b"), "/b");
  assert.equal(paths.basename("/a/file.txt"), "file.txt");
  assert.equal(paths.dirname("/a/file.txt"), "/a");
  assert.equal(paths.extname("/a/file.txt"), ".txt");
  assert.equal(paths.isAbsolute("/a/file.txt"), true);
  assert.equal(paths.normalize("/a/../b"), "/b");
  assert.equal(paths.resolve("workspace", "file.txt"), "/workspace/file.txt");
  assert.equal(paths.relative("/workspace", "/workspace/file.txt"), "file.txt");
}
for (const [entry, options] of [[defaultEntry, {}], [nodeEntry, { regexExecutor: createNodeRegexProvider() }]]) {
  assert.deepEqual(entry.createAgentCommands().map(command => command.name).sort(), expectedAgentCommandNames);
  const nested = await runNestedCommands(entry, options);
  assert.deepEqual(nested.failures, []);
  for (const result of nested.results) {
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2\n");
    assert.equal(result.stderr, "");
  }
}
// Node adds the worker kill-after policy through the canonical portable shell.
assert.equal(Object.getPrototypeOf(nodeEntry.Shell.prototype), defaultEntry.Shell.prototype);
assert.equal(defaultEntry.ShellLimitError, nodeEntry.ShellLimitError);
assert.equal(defaultEntry.FsError, nodeEntry.FsError);
assert.equal(defaultEntry.createMemoryFuseFileSystem, nodeEntry.createMemoryFuseFileSystem);
assert.equal(defaultEntry.createCommandArguments, nodeEntry.createCommandArguments);
const carrier = defaultEntry.createCommandArguments(["nested"]);
assert.equal(nodeEntry.getCommandArguments({ args: carrier.args, argumentValues: carrier }), carrier);
assert.throws(() => nodeEntry.getCommandArguments({ args: carrier.args, argumentValues: { ...carrier } }), /Expected owned command arguments/);
assert.throws(() => nodeEntry.getCommandArguments({ args: [...carrier.args], argumentValues: carrier }), defaultEntry.CommandArgumentIdentityError);
const bytes = carrier.withValues([new Uint8Array([255, 0])]);
assert.deepEqual(Array.from(nodeEntry.createCommandArguments(bytes.values).bytes(0)), [255, 0]);
for (const provider of [undefined, createNodeRegexProvider()]) {
  const fs = defaultEntry.createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/notes");
  await writeFuseFile(fs, "/notes/report.txt", new TextEncoder().encode("report\n"));
  const shell = new defaultEntry.Shell({ fs: fs }).use(nodeEntry.agentCommands({ regexExecutor: provider }));
  try {
    const report = await shell.exec("printf /notes/report.txt | xargs cat");
    assert.equal(report.exitCode, 0, report.stderr);
    assert.equal(report.stdout, "report\n");
    const environment = await shell.exec("env NOTE=local env");
    assert.equal(environment.exitCode, 0, environment.stderr);
    assert.ok(environment.stdout.split("\n").includes("NOTE=local"));
    assert.equal((await shell.exec("printf hello | xargs node")).exitCode, 127);
    const matched = await shell.exec(provider === undefined ? "printf 'abc\\n' | egrep '^abc$'" : "printf 'Abc\\n' | grep -i abc");
    assert.equal(matched.exitCode, 0, matched.stderr);
    assert.equal(matched.stdout, provider === undefined ? "abc\n" : "Abc\n");
    for (const [script, stdout, exitCode] of [
      ["expr abc : 'a.*'", "3\n", 0],
      ["expr abc : 'a\\(.\\)c'", "b\n", 0],
      ["expr ba : a", "0\n", 1],
    ]) {
      const expression = await shell.exec(script);
      assert.equal(expression.exitCode, exitCode, expression.stderr);
      assert.equal(expression.stdout, stdout, script);
      assert.equal(expression.stderr, "", script);
    }
  } finally { await shell.dispose(); }
}
await verifyCmpCommands(defaultEntry);
await verifyCmpCommands(nodeEntry);
await verifyFmtCommands(defaultEntry);
await verifyFmtCommands(nodeEntry);
await verifyShufCommands(defaultEntry);
await verifyShufCommands(nodeEntry);
await verifyNumfmtCommands(defaultEntry);
await verifyNumfmtCommands(nodeEntry);
await verifyTruncateCommands(defaultEntry);
await verifyTruncateCommands(nodeEntry);
await verifyZipCommands(defaultEntry);
await verifyZipCommands(nodeEntry);
await verifyCsplitCommands(defaultEntry);
await verifyCsplitCommands(nodeEntry);
await verifyPrCommands(defaultEntry);
await verifyPrCommands(nodeEntry);
await verifyTsortCommands(defaultEntry);
await verifyFactorCommands(defaultEntry);
await verifyGetoptCommands(defaultEntry);
await verifyHexdumpCommands(defaultEntry);
await verifyTsortCommands(nodeEntry);
await verifyFactorCommands(nodeEntry);
await verifyGetoptCommands(nodeEntry);
await verifyHexdumpCommands(nodeEntry);
await verifyMdqCommands(defaultEntry);
await verifyMdqCommands(nodeEntry);
assert.deepEqual(createAgentCommands().map(command => command.name).sort(), expectedAgentCommandNames);
const boundedShell = new Shell({ fs: createMemoryFuseFileSystem() }).use(
  agentCommands({ regexExecutor: createBoundedRegexProvider() }),
);
try {
  for (const [script, expected] of [...checksumWorkflows, ...nullDeviceWorkflows]) {
    const result = await boundedShell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected, script);
    assert.equal(result.stderr, "", script);
  }
  for (const script of ["env jq -nc '1+1'", "printf '\"1+1\"' | xargs jq -nc"]) {
    const result = await boundedShell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2\n");
    assert.equal(result.stderr, "");
  }
} finally { await boundedShell.dispose(); }
for (const entry of ["@poe-platform/safe-bash", "@poe-platform/safe-bash/node"]) {
  const { Shell: EntryShell, agentCommands: commands } = await import(entry);
  for (const boxed of [false, true]) {
    for (const chunkSize of [1, 3, 65_536]) {
      const memory = createMemoryFuseFileSystem();
      await writeFuseFile(memory, "/note", new TextEncoder().encode("hello\n"));
      const read = memory.read.bind(memory);
      memory.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, chunkSize), options);
      const fs = createMountFuseFileSystem([{path: '/', core: createReadOnlyFuseFileSystem(createMemoryFuseFileSystem()), readOnly: false}, {path: "/data", core: boxed ? createReadOnlyFuseFileSystem(memory) : memory, readOnly: false}, {path: "/scratch", core: createMemoryFuseFileSystem(), readOnly: false}]);
      const shell = new EntryShell({ fs: fs }).use(commands());
      try {
        for (const [script, expected] of [
          ["cat /data/note", "hello\n"], ["cat < /data/note", "hello\n"],
          ["read -r value < /data/note; printf '%s' \"$value\"", "hello"],
          ["printf '%s' \"$(< /data/note)\"", "hello"],
        ]) {
          const output = await shell.exec(script);
          assert.equal(output.stderr, "", `${entry}, chunkSize=${chunkSize}, boxed=${boxed}: ${script}`);
          assert.equal(output.exitCode, 0);
          assert.equal(output.stdout, expected);
        }
        assert.equal((await shell.exec("wc -c < /data/note", { limits: { maxInputBytes: 6, maxOutputBytes: 4 } })).stdout.trim(), "6");
        const oversized = await shell.exec("cat < /data/note", { limits: { maxInputBytes: 5 } });
        assert.equal(oversized.exitCode, 1);
        assert.match(oversized.stderr, /EFBIG|file too large/i);
      } finally { await shell.dispose(); }
    }
  }
}
const result = await run("return values.map(value => value * 2);", {
  bindings: { values: [2, 3] }, budget: new Budget({ maxSteps: 1000 }),
});
assert.equal(result.ok, true);
assert.deepEqual(result.returnValue, [4, 6]);
for (const entry of ["@poe-platform/safe-js", "@poe-platform/safe-js/core"]) {
  const { Budget: EntryBudget, run: execute } = await import(entry);
  const functionResult = await execute(`
    function Counter(value) { this.value = value; }
    Counter.label = "counter";
    Counter.fn = Counter.prototype = { read: function () { return this.value; } };
    function Child(value) { Counter.call(this, value); }
    Child.prototype = Object.create(Counter.prototype, {
      constructor: { value: Child, writable: true, configurable: true }
    });
    const child = new Child(7);
    const Bound = Child.bind(null, 9);
    const arrow = () => 1;
    arrow.label = "arrow";
    let denied = false;
    try { new arrow(); } catch (error) { denied = true; }
    return [Counter.label, child.read(), child instanceof Child,
      child instanceof Counter, Counter.fn === Counter.prototype,
      child.constructor === Child, new Bound().read(), arrow.label,
      denied, Counter.constructor === Function, Array.constructor === Function, Object.keys(Child.prototype).length];
  `, { budget: new EntryBudget({ maxSteps: 10_000, dataSize: 100_000 }) });
  assert.equal(functionResult.ok, true, entry);
  assert.deepEqual(functionResult.returnValue, ["counter", 7, true, true, true, true, 9, "arrow", true, true, true, 0], entry);
}
for (const chunkSize of [4096, 65_536]) {
  const fs = createMemoryFuseFileSystem();
  const read = fs.read.bind(fs);
  fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, chunkSize), options);
  await writeFuseFile(fs, "/large", new Uint8Array(65_537));
  const shell = new Shell({ fs: fs, limits: { maxInputBytes: 65_537, maxOutputBytes: 65_536 } }).use(agentCommands());
  try {
    const output = await shell.exec("wc -c < /large");
    assert.equal(output.exitCode, 0, output.stderr);
    assert.equal(output.stdout.trim(), "65537");
  } finally { await shell.dispose(); }
}
const source = createMemoryFuseFileSystem();
const target = createMemoryFuseFileSystem();
await writeFuseFile(source, "/input", new Uint8Array([42]));
const publish = target.publish.bind(target);
let publications = 0;
target.publish = async (parent, name, contents, options) => {
  assert.equal(options.expected, null);
  publications++;
  return publish(parent, name, contents, options);
};
const mountRoot = createMemoryFuseFileSystem();
const mounted = createMountFuseFileSystem([{path: '/', core: mountRoot, readOnly: false}, {path: "/source", core: source, readOnly: false}, {path: "/target", core: target, readOnly: false}]);
try {
  const guestFs = makeFsModule({ adapter: mounted });
  await guestFs.copyFile("/source/input", "/target/copy", 1);
  assert.equal(publications, 1);
  await assert.rejects(guestFs.copyFile("/source/input", "/target/copy", 1), { code: "EEXIST" });
  assert.equal(publications, 1);
  assert.deepEqual(await readFuseFile(target, "/copy"), new Uint8Array([42]));
} finally { await mounted.destroy(); await mountRoot.destroy(); await source.destroy(); await target.destroy(); }
console.log("Scoped SafeJS, shell, canonical filesystem, copy options and input limits passed");

import { verifyIconvCommands } from "./safe-packages-iconv.mjs";
await verifyIconvCommands(defaultEntry);
await verifyIconvCommands(nodeEntry);

import { verifyLineEndingCommands } from "./safe-packages-line-endings.mjs";
import { verifyLlmCommands } from "./safe-packages-llm.mjs";
await verifyLlmCommands();
import { verifyLlmCollections } from "./safe-packages-llm-collections.mjs";
await verifyLlmCollections();
await verifyLineEndingCommands(defaultEntry);
await verifyLineEndingCommands(nodeEntry);

import "./safe-packages-curl.mjs";

await (await import("./safe-packages-expr.mjs")).verification;
import { verification as playwrightVerification } from "./safe-packages-playwright.mjs";
await playwrightVerification;

await (await import("./safe-packages-pr.mjs")).verification;
import { verification as ddVerification } from "./safe-packages-dd.mjs";
await ddVerification;

await (await import("./safe-packages-csplit.mjs")).verification;
await (await import("./safe-packages-shuf.mjs")).verification;

await (await import("./safe-packages-diff.mjs")).verification;

assert.throws(() => import.meta.resolve("safe-bash-command-du"), { code: "ERR_MODULE_NOT_FOUND" });

await (await import("./safe-packages-split.mjs")).verification;

assert.throws(() => import.meta.resolve("safe-bash-command-hexdump"), { code: "ERR_MODULE_NOT_FOUND" });

assert.throws(() => import.meta.resolve("safe-bash-command-file"), { code: "ERR_MODULE_NOT_FOUND" });
assert.throws(() => import.meta.resolve("safe-bash-mime-engine"), { code: "ERR_MODULE_NOT_FOUND" });

assert.throws(() => import.meta.resolve("safe-bash-command-op"), { code: "ERR_MODULE_NOT_FOUND" });
await (await import("./safe-packages-op.mjs")).verification;

import "./safe-packages-safejs.mjs";

for (const name of ["safe-bash-command-pptx", "safe-bash-pptx-engine", "safe-bash-presentation-engine"]) {
  assert.throws(() => import.meta.resolve(name), { code: "ERR_MODULE_NOT_FOUND" });
}
await (await import("./safe-packages-pptx.mjs")).verification;
await (await import("./safe-packages-sips.mjs")).verification;
