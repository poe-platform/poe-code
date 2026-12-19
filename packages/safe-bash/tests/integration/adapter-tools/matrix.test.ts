import { readFuseFile, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { ShellLimitError, type ByteSource, type ShellResult } from "../../../src/index.js";
import {
  allFamiliesDispatched, change, original, payload, revised, snapshotTree, success,
  withFixture, writableAdapters,
} from "./fixtures.js";
import { withRmdirFixture } from "./profiles/rmdir-fixtures.js";

const digest = createHash("sha256").update(payload).digest("hex");
const options = { timeout: 20_000 };
const todoPipeline = "find src -type f -name '*.txt' | xargs rg --no-heading --no-filename '^TODO' | sed 's/^TODO //' | awk '{ print $1 \":\" $2 }' | jq -R '.' | jq -s '.'";
const sedConditionalWriteError = "sed: ENOTSUP: Replace edited files while preserving their hard links (-i) requires unavailable filesystem operations: publish, sed\n";
const sedMutationError = "sed: ENOTSUP: operation not supported\n";
// These are independently declared provider guarantees, not runtime capability
// probes that could silently turn a regression into a passing unsupported case.
const profiles = {
  memory: { revisionGuards: true, patchPublication: true, sedInPlaceError: null },
  real: { revisionGuards: false, patchPublication: false, sedInPlaceError: sedConditionalWriteError },
  s3: { revisionGuards: true, patchPublication: false, sedInPlaceError: sedMutationError },
  webdav: { revisionGuards: true, patchPublication: false, sedInPlaceError: sedMutationError },
  mount: { revisionGuards: false, patchPublication: false, sedInPlaceError: "sed: ENOTSUP: native filesystem cannot compare exact revisions\n" },
  overlay: { revisionGuards: true, patchPublication: true, sedInPlaceError: null },
};
const patchPublicationError = "patch: filesystem does not support conditional patch publication\n";

function refusal(result: ShellResult, stderr: string, exitCode = 2, stdout = ""): void {
  assert.equal(result.exitCode, exitCode, result.stderr);
  assert.equal(result.stdout, stdout);
  assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(stdout));
  assert.equal(result.stderr, stderr);
}

test("memory: cancellation interrupts actual blocked command pipeline", options, async () => {
  await withFixture("memory", async ({ exec, shell, dispatched }) => {
    const controller = new AbortController();
    const reason = new Error("adapter-tools deterministic cancellation");
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    let dispatchReady!: () => void;
    const ready = new Promise<void>(resolve => { dispatchReady = resolve; });
    const pipelineCommands = new Set(["cat", "gzip", "sha256sum"]);
    shell.use(async (context, next) => {
      pipelineCommands.delete(context.command);
      if (pipelineCommands.size === 0) dispatchReady();
      return next();
    });
    let returned = false;
    const stdin: ByteSource = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            entered();
            return new Promise<IteratorResult<Uint8Array>>((_resolve, reject) => {
              if (controller.signal.aborted) reject(controller.signal.reason);
              else controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
            });
          },
          async return() { returned = true; return { done: true, value: undefined }; },
        };
      },
    };
    const timer = setTimeout(() => controller.abort(new Error("cancellation readiness deadline")), 3000);
    try {
      const task = exec("cat | gzip -c | sha256sum", { stdin, signal: controller.signal });
      const rejection = assert.rejects(task, error => error === reason);
      void rejection.catch(() => {});
      await Promise.race([Promise.all([started, ready]), task]);
      controller.abort(reason);
      await rejection;
      assert.equal(returned, true, "caller iterator released");
      assert.ok(dispatched.includes("cat"));
      assert.ok(dispatched.includes("gzip"));
      assert.ok(dispatched.includes("sha256sum"));
      const before = dispatched.length;
      await assert.rejects(exec("cat payload.bin", { signal: controller.signal }), error => error === reason);
      assert.equal(dispatched.length, before, "pre-aborted execution dispatches nothing");
    } finally {
      clearTimeout(timer);
      controller.abort(reason);
    }
    success(await exec("cat", { stdin: original }), original);
  });
});

test("memory: unknown commands and invalid command arguments", options, async () => {
  await withFixture("memory", async ({ exec }) => {
    const unknown = await exec("adapter_tools_nonexistent_command");
    assert.equal(unknown.exitCode, 127);
    assert.match(unknown.stderr, /not found/);
    const invalid = await exec("rg '[' src/tasks.txt");
    assert.equal(invalid.exitCode, 2);
    assert.notEqual(invalid.stderr, "");
  });
});

for (const backend of writableAdapters) {
  const profile = profiles[backend];
  const patchStatus = backend === "s3" ? "patching file target.txt\n" : "";
  const reverseStatus = backend === "s3" ? `${patchStatus}Reversed (or previously applied) patch detected!  Assuming -R.\n` : "";
  const patchError = backend === "s3"
    ? "patch: commit stopped; 0/1 files committed; failing operation may have side effects; path /work/target.txt: ENOTSUP: operation not supported\n"
    : backend === "webdav" ? "patch: ENOTSUP: operation not supported\n" : patchPublicationError;
  // Mount exposes publication, so its unguarded patch file is rejected first.
  const patchFileError = backend === "mount" ? "patch: diff input requires revision guards\n" : patchError;
  test(`${backend}: aggregate six-family flow with ${profile.patchPublication ? "patch publication" : "explicit publication refusal"}`, options, async () => {
    await withFixture(backend, async fixture => {
      const { exec, fs, dispatched } = fixture;
      success(await exec(`set -o pipefail; ${todoPipeline} > report.json; status=$?; cat report.json; exit "$status"`));
      assert.deepEqual(JSON.parse(Buffer.from(await readFuseFile(fs, "/work/report.json")).toString()), ["alpha:2", "beta:3"]);
      success(await exec("jq -r '.[]' < report.json"), "alpha:2\nbeta:3\n");
      success(await exec("set -o pipefail; cat < payload.bin | gzip -c > payload.gz"), "");
      success(await exec("set -o pipefail; gzip -dc < payload.gz | sha256sum"), `${digest}  -\n`);
      const diff = await exec("diff -u --label target.txt --label target.txt old.txt new.txt > generated.diff");
      if (!profile.revisionGuards) {
        refusal(diff, "diff: diff input requires revision guards\n");
        assert.deepEqual(await readFuseFile(fs, "/work/generated.diff"), new Uint8Array());
        const beforePatch = await snapshotTree(fs);
        refusal(await exec("patch -i change.diff"), patchFileError);
        assert.deepEqual(await snapshotTree(fs), beforePatch, "unguarded input is refused before any target mutation");
        allFamiliesDispatched(dispatched);
        return;
      }
      assert.equal(diff.exitCode, 1, diff.stderr);
      assert.equal(diff.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/generated.diff")).toString(), change);
      const beforeDryRun = await snapshotTree(fs);
      const dryRun = await exec("patch --dry-run -i generated.diff");
      success(dryRun, "checking file target.txt\n");
      assert.deepEqual(await snapshotTree(fs), beforeDryRun);
      const beforePatch = await snapshotTree(fs);
      const patched = await exec("patch -i generated.diff > patch.log && diff -q target.txt new.txt && cat target.txt");
      if (profile.patchPublication) success(patched, revised);
      else {
        refusal(patched, patchError);
        assert.deepEqual(await snapshotTree(fs), { ...beforePatch, "/work/patch.log": new TextEncoder().encode(patchStatus) }, "unsupported patch publication leaves targets and namespace unchanged apart from shell redirection");
        success(await exec("cat target.txt"), original);
      }
      allFamiliesDispatched(dispatched);
      if (fixture.s3 && backend !== "mount") {
        assert.ok(fixture.s3.requests.some(request => request.operation === "getObject"));
        assert.ok(fixture.s3.requests.some(request => request.operation === "listObjectsV2"));
      }
      if (fixture.dav) for (const method of ["PROPFIND", "GET", "PUT"]) {
        assert.ok(fixture.dav.requests.some(request => request.init.method === method), `actual HTTP ${method}`);
      }
    });
  });

  test(`${backend}: binary stdin, compression, hashes and redirected bytes`, options, async () => {
    await withFixture(backend, async ({ exec, fs }) => {
      success(await exec("set -o pipefail; cat | gzip -c | tee stream.gz | gzip -dc > roundtrip.bin", { stdin: payload }), "");
      assert.deepEqual(await readFuseFile(fs, "/work/roundtrip.bin"), payload);
      assert.deepEqual(new Uint8Array(gunzipSync(await readFuseFile(fs, "/work/stream.gz"))), payload);
      const collected: Uint8Array[] = [];
      const result = await exec("cat roundtrip.bin", { stdout: { async write(chunk) { collected.push(new Uint8Array(chunk)); } } });
      success(result);
      assert.deepEqual(result.stdoutBytes, payload);
      assert.deepEqual(new Uint8Array(Buffer.concat(collected)), payload);
      success(await exec("sha256sum roundtrip.bin > checksums && sha256sum -c checksums"), "roundtrip.bin: OK\n");
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/checksums")).toString(), `${digest}  roundtrip.bin\n`);
      assert.deepEqual(await readFuseFile(fs, "/work/payload.bin"), payload);
    });
  });

  test(`${backend}: cwd, supplied stdin and explicitly empty stdin`, options, async () => {
    await withFixture(backend, async ({ exec }) => {
      success(await exec("set -o pipefail; cd src && pwd && cat tasks.txt | rg '^TODO' | sed 's/TODO/DONE/' | awk '{ print $2 }'"), "/work/src\nalpha\nbeta\n");
      success(await exec("set -o pipefail; rg '^TODO' | sed 's/^TODO //' | jq -R '.'", { stdin: "DONE ignored\nTODO supplied\n" }), '"supplied"\n');
      for (const result of [await exec("rg '^TODO' < empty.txt"), await exec("rg '^TODO'", { stdin: "" })]) {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.equal(result.stdout, "", "explicit empty input must not trigger recursive cwd search");
        assert.equal(result.stderr, "");
      }
      success(await exec("cat tasks.txt", { cwd: "/work/src" }), "TODO alpha 2\nTODO beta 3\nDONE gamma 7\n");
    });
  });

  test(`${backend === "webdav" ? "webdav configured atomic-empty" : backend}: create, transfer, append, inspect and remove files with explicit copy admission`, options, async () => {
    await withRmdirFixture(backend, async ({ exec, fs }) => {
      success(await exec("mkdir -p scratch/nested && cp old.txt scratch/nested/copy.txt && printf 'gamma\\n' >> scratch/nested/copy.txt && cat scratch/nested/copy.txt"), `${original}gamma\n`);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/old.txt")).toString(), original);
      success(await exec("find scratch -type f | sort"), "scratch/nested/copy.txt\n");
      success(await exec("rm scratch/nested/copy.txt && rmdir scratch/nested && rmdir scratch && test ! -e scratch"), "");
    });
  });

  test(`${backend}: copy admission and same-view move preserve bytes`, options, async () => {
    await withFixture(backend, async ({ exec, fs }) => {
      const before = await snapshotTree(fs);
      success(await exec("cp payload.bin move-source.bin"), "");
      assert.deepEqual(await readFuseFile(fs, "/work/move-source.bin"), payload);
      success(await exec("mv move-source.bin moved.bin"), "");
      assert.deepEqual(await readFuseFile(fs, "/work/moved.bin"), payload);
      assert.deepEqual(await readFuseFile(fs, "/work/payload.bin"), payload);
      success(await exec("test ! -e move-source.bin"), "");
      assert.deepEqual(await snapshotTree(fs), { ...before, "/work/moved.bin": payload });
    });
  });

  test(`${backend}: touch creates an empty file successfully`, options, async () => {
    await withFixture(backend, async ({ exec, fs }) => {
      const result = await exec("touch touched.txt");
      assert.deepEqual(await readFuseFile(fs, "/work/touched.txt"), new Uint8Array(), "inspect partial creation even when touch reports failure");
      success(result, "");
    });
  });

  test(`${backend}: in-place edit, diff-to-patch stdin and ${profile.patchPublication ? "reverse publication" : "mutation refusal"}`, options, async () => {
    await withFixture(backend, async ({ exec, fs }) => {
      const before = await snapshotTree(fs);
      const edited = await exec("sed -i 's/beta/BETA/' old.txt && diff -q old.txt new.txt");
      if (profile.sedInPlaceError === null) {
        success(edited, "");
        assert.deepEqual(await snapshotTree(fs), { ...before, "/work/old.txt": new TextEncoder().encode(revised) }, "in-place sed changes only its target");
      } else {
        refusal(edited, profile.sedInPlaceError, 4);
        assert.deepEqual(await snapshotTree(fs), before, "unsupported in-place editing preserves all namespace entries and bytes");
        success(await exec("sed 's/beta/BETA/' old.txt > edited.txt"), "");
        assert.deepEqual(await snapshotTree(fs), { ...before, "/work/edited.txt": new TextEncoder().encode(revised) }, "streaming sed can write a separate file without replacing the source");
      }
      const beforePatch = await snapshotTree(fs);
      if (!profile.patchPublication) {
        for (const source of ["cat change.diff | patch", "patch --batch -R -i change.diff", "patch -i change.diff"]) {
          refusal(await exec(source), source.startsWith("cat ") ? patchError : patchFileError, 2, source === "patch --batch -R -i change.diff" ? reverseStatus : patchStatus);
          assert.deepEqual(await snapshotTree(fs), beforePatch);
        }
      }
      const patched = await exec("cat change.diff | patch > patch.log && diff -q target.txt new.txt && patch -R -i change.diff > reverse.log && cat target.txt");
      if (profile.patchPublication) success(patched, original);
      else {
        refusal(patched, patchError);
        assert.deepEqual(await snapshotTree(fs), { ...beforePatch, "/work/patch.log": new TextEncoder().encode(patchStatus) });
        refusal(await exec("patch --batch -R -i change.diff > reverse.log"), patchFileError);
        assert.deepEqual(await snapshotTree(fs), { ...beforePatch, "/work/patch.log": new TextEncoder().encode(patchStatus), "/work/reverse.log": new TextEncoder().encode(reverseStatus) });
        success(await exec("cat target.txt"), original);
      }
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/target.txt")).toString(), original);
      // The six-family flow above verifies refusal before reading native inputs.
      if (!profile.revisionGuards) return;
      const diff = await exec(`diff -u --label target.txt --label target.txt target.txt new.txt | tee streamed.diff | patch${profile.patchPublication ? "" : " --dry-run"} > patch.log`);
      success(diff, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/streamed.diff")).toString(), change);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/target.txt")).toString(), profile.patchPublication ? revised : original);
      if (!profile.patchPublication) {
        assert.deepEqual(await snapshotTree(fs), {
          ...beforePatch, "/work/patch.log": new TextEncoder().encode("checking file target.txt\n"),
          "/work/reverse.log": new TextEncoder().encode(reverseStatus), "/work/streamed.diff": new TextEncoder().encode(change),
        }, "dry-run writes only its status and streamed input while preserving target bytes");
      }
    });
  });

  test(`${backend}: in-place backups follow the declared mutation capability`, options, async () => {
    await withFixture(backend, async ({ exec, fs }) => {
      const before = await snapshotTree(fs);
      const edited = await exec("sed -i.bak 's/beta/BETA/' old.txt");
      // Backups retain the original inode; overlay cannot move a lower-only inode.
      const backupError = backend === "overlay" ? sedMutationError : profile.sedInPlaceError;
      if (backupError === null) {
        success(edited, "");
        assert.deepEqual(await snapshotTree(fs), {
          ...before, "/work/old.txt": new TextEncoder().encode(revised),
          "/work/old.txt.bak": new TextEncoder().encode(original),
        }, "successful editing preserves the complete original in its backup");
      } else {
        refusal(edited, backupError, 4);
        assert.deepEqual(await snapshotTree(fs), before, "refused editing cannot create a backup or modify any file");
      }
    });
  });

  test(`${backend}: missing paths and stderr redirection`, options, async () => {
    await withFixture(backend, async ({ exec, fs }) => {
      const missing = await exec("cat missing.txt 2> error.log");
      assert.equal(missing.exitCode, 1);
      assert.equal(missing.stderr, "");
      assert.equal(missing.stdout, "");
      assert.match(Buffer.from(await readFuseFile(fs, "/work/error.log")).toString(), /ENOENT.*missing\.txt/);
      const beforeRedirect = await snapshotTree(fs);
      const redirect = await exec("cat < missing.txt");
      assert.equal(redirect.exitCode, 1);
      assert.equal(redirect.stdout, "");
      assert.equal(redirect.stderr, "shell: line 1: missing.txt: No such file or directory\n");
      assert.deepEqual(await snapshotTree(fs), beforeRedirect, "missing input redirect preserves namespace and bytes");
    });
  });

  test(`${backend}: output limit terminates real binary reads`, options, async () => {
    await withFixture(backend, async ({ exec }) => {
      await assert.rejects(exec("cat payload.bin", { limits: { maxOutputBytes: 32 } }),
        error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      success(await exec("cat old.txt"), original);
    });
  });
}

test("mount: cross-backend pipelines and retained named-file reads preserve bytes", options, async () => {
  await withFixture("mount", async ({ exec, fs, s3 }) => {
    for (const source of [
      "set -o pipefail; cat payload.bin | gzip -c > /objects/archive.gz",
      "cp payload.bin /objects/copied.bin",
      "cp /objects/seed.bin returned.bin",
    ]) success(await exec(source), "");
    const before = { ...await snapshotTree(fs), ...await snapshotTree(fs, "/objects") };
    const inflated = await exec("gzip -dc /objects/archive.gz");
    success(inflated);
    assert.deepEqual(inflated.stdoutBytes, payload);
    assert.deepEqual({ ...await snapshotTree(fs), ...await snapshotTree(fs, "/objects") }, before);
    success(await exec("set -o pipefail; gzip -dc < /objects/archive.gz | sha256sum"), `${digest}  -\n`);
    assert.deepEqual(await readFuseFile(fs, "/work/returned.bin"), payload);
    assert.deepEqual(await readFuseFile(fs, "/objects/copied.bin"), payload);
    assert.deepEqual(await readFuseFile(fs, "/objects/seed.bin"), payload);
    assert.ok(s3?.requests.some(request => request.operation === "putObject"));
    assert.ok(s3?.requests.some(request => request.operation === "getObject"));
  });
});

test("overlay: edit and remove lower files without changing the lower layer", options, async () => {
  await withFixture("overlay", async ({ exec, fs, lower }) => {
    assert.ok(lower);
    const before = await snapshotTree(lower);
    success(await exec("patch -i change.diff > /dev/null && rm old.txt && diff -q target.txt new.txt && test ! -e old.txt"), "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/target.txt")).toString(), revised);
    assert.equal(Buffer.from(await readFuseFile(lower, "/work/target.txt")).toString(), original);
    assert.equal(Buffer.from(await readFuseFile(lower, "/work/old.txt")).toString(), original);
    assert.deepEqual(await snapshotTree(lower), before, "staged overlay publication and removal preserve the complete lower layer");
  });
});

test("readonly: all six aggregate families can inspect without mutation", options, async () => {
  await withFixture("readonly", async ({ exec, fs, dispatched }) => {
    const before = await snapshotTree(fs);
    const report = await exec(`set -o pipefail; ${todoPipeline}`);
    success(report);
    assert.deepEqual(JSON.parse(report.stdout), ["alpha:2", "beta:3"]);
    success(await exec("set -o pipefail; cat payload.bin | gzip -c | gzip -dc | sha256sum"), `${digest}  -\n`);
    success(await exec("diff -q old.txt target.txt"), "");
    success(await exec("patch --dry-run -i change.diff"));
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/target.txt")).toString(), original);
    assert.deepEqual(await snapshotTree(fs), before);
    allFamiliesDispatched(dispatched);
  });
});

test("overlay: in-place backup retains an upper-layer inode and preserves the lower layer", options, async () => {
  await withFixture("overlay", async ({ exec, fs, lower }) => {
    assert.ok(lower);
    const lowerBefore = await snapshotTree(lower);
    success(await exec("cp old.txt upper.txt"), "");
    const before = await snapshotTree(fs);
    const originalEntry = await resolveFusePath(fs, "/work/upper.txt");
    try {
      success(await exec("sed -i.bak 's/beta/BETA/' upper.txt"), "");
      const backup = await resolveFusePath(fs, "/work/upper.txt.bak");
      try {
        assert.equal(backup.ino, originalEntry.ino, "backup keeps the original inode");
      } finally { await backup.forget(); }
      assert.deepEqual(await snapshotTree(fs), {
        ...before, "/work/upper.txt": new TextEncoder().encode(revised),
        "/work/upper.txt.bak": new TextEncoder().encode(original),
      });
      assert.deepEqual(await snapshotTree(lower), lowerBefore);
    } finally { await originalEntry.forget(); }
  });
});

test("structured capability gap: raw slurped text can be split into lines", options, async () => {
  await withFixture("memory", async ({ exec }) => {
    const result = await exec("jq -R -s 'split(\"\\n\") | map(select(length > 0))'", { stdin: "alpha\nbeta\n" });
    success(result);
    assert.deepEqual(JSON.parse(result.stdout), ["alpha", "beta"]);
  });
});

for (const source of [
  "printf 'changed' > target.txt", "printf 'changed' >> target.txt",
  "mkdir denied", "cp old.txt denied.txt", "mv old.txt denied.txt", "rm old.txt",
  "sed -i 's/beta/BETA/' target.txt", "patch -i change.diff", "gzip payload.bin",
]) {
  test(`readonly: rejects mutation: ${source}`, options, async () => {
    await withFixture("readonly", async ({ exec, fs }) => {
      const before = await snapshotTree(fs);
      const result = await exec(source);
      assert.notEqual(result.exitCode, 0, "readonly mutation must fail");
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/target.txt")).toString(), original);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/old.txt")).toString(), original);
      assert.deepEqual(await readFuseFile(fs, "/work/payload.bin"), payload);
      success(await exec("test ! -e denied && test ! -e denied.txt && test ! -e payload.bin.gz"), "");
      assert.deepEqual(await snapshotTree(fs), before, "readonly preserves the entire namespace and bytes");
      if (source === "printf 'changed' > target.txt" || source === "printf 'changed' >> target.txt") {
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "shell: line 1: target.txt: Read-only file system\n");
      } else if (source === "sed -i 's/beta/BETA/' target.txt") {
        refusal(result, "sed: EROFS: read-only file system\n", 4);
      } else if (source === "patch -i change.diff") {
        refusal(result, "patch: EROFS: read-only file system, access\n");
      } else {
        assert.match(result.stderr, /EROFS/, "actual readonly filesystem error, not an unrelated command failure");
      }
    });
  });
}
