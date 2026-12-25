import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTrashCommand, type TrashBackend, type TrashLimits } from "./index.js";

function recordingBackend() {
  const puts: { path: string; directory: string | undefined }[] = [];
  const lists: (string | undefined)[] = [];
  const backend: TrashBackend = {
    async put(path, _context, directory) {
      puts.push({ path, directory });
      if (path === "/work/missing") throw Object.assign(new Error("missing"), { code: "ENOENT" });
      if (path === "/work/denied") throw Object.assign(new Error("denied"), { code: "EACCES" });
    },
    async list(_context, directory) {
      lists.push(directory);
      return [{ item: "id", path: directory ?? "/file", deletionDate: "2026-12-15T09:08:07" }];
    },
    async restore() { assert.fail("unexpected restore"); },
  };
  async function run(name: string, args: string[], limits?: Partial<TrashLimits>) {
    let stdout = "", stderr = "";
    const values = createCommandArguments(args);
    const result = await createTrashCommand({ backend, ...(limits ? { limits } : {}) }, name).execute({
      command: name, args: values.args, argumentValues: values, cwd: "/work", env: {},
      fs: {} as CommandContext["fs"], stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  }
  return { puts, lists, run };
}

for (const command of ["trash-put", "trash-list"]) {
  test(`${command} information options do not call the backend`, async () => {
    const { run, puts, lists } = recordingBackend();
    for (const option of ["--help", "-h", "--version"]) {
      const result = await run(command, command === "trash-put" ? ["file", option] : [option]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.ok(result.stdout.includes(option === "--version" ? "safe-bash" : "Usage:"));
    }
    assert.deepEqual(puts, []);
    assert.deepEqual(lists, []);
  });

  test(`${command} rejects malformed options before calling the backend`, async () => {
    const { run, puts, lists } = recordingBackend();
    for (const args of [["file", "--unknown"], ["--trash-dir"], ["--trash-dir="], ["--trash-dir=a\0b"]]) {
      assert.equal((await run(command, args)).exitCode, command === "trash-put" ? 2 : 1);
    }
    assert.deepEqual(puts, []);
    assert.deepEqual(lists, []);
  });
}

test("trash-put rejects usage errors with status 2 before calling the backend", async () => {
  const { run, puts, lists } = recordingBackend();
  for (const args of [[], ["--"], ["-f"], ["--force"], ["-fv"], ["--bad"], ["file", "--bad"], ["--for"], ["file", "--for"], ["-x"]]) {
    const result = await run("trash-put", args);
    assert.equal(result.exitCode, 2, JSON.stringify(args));
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("trash-put: "));
  }
  assert.equal((await run("trash", ["-f"])).exitCode, 2);
  assert.deepEqual(puts, []);
  assert.deepEqual(lists, []);
});

test("trash-put force ignores only missing paths", async () => {
  const { run, puts } = recordingBackend();
  assert.deepEqual(await run("trash-put", ["missing", "-f", "file"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(puts.map(call => call.path), ["/work/missing", "/work/file"]);
  assert.equal((await run("trash-put", ["missing"])).exitCode, 74);
  assert.equal((await run("trash-put", ["-f", "denied"])).exitCode, 74);
});

for (const flag of ["-d", "--directory", "-r", "-R", "--recursive", "-drR"]) {
  test(`trash-put accepts ${flag} as a no-op`, async () => {
    const { run, puts } = recordingBackend();
    assert.deepEqual(await run("trash-put", [flag, "a", flag, "folder", "--", flag]), {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.deepEqual(puts.map(call => call.path), ["/work/a", "/work/folder", `/work/${flag}`]);
    assert.equal((await run("trash-put", [flag])).exitCode, 2);
    assert.equal(puts.length, 3);
  });
}

test("trash compatibility flags compose with force, verbosity, and the alias", async () => {
  const { run, puts } = recordingBackend();
  assert.deepEqual(await run("trash", ["-drRfv", "missing", "folder"]), {
    exitCode: 0, stdout: "", stderr: "trash: trashed 'folder'\n",
  });
  assert.deepEqual(puts.map(call => call.path), ["/work/missing", "/work/folder"]);
  for (const name of ["trash-list", "trash-restore"]) {
    assert.equal((await run(name, ["--recursive"])).exitCode, 1);
  }
});

// trash-put processes each operand; a failed file does not prevent independent files
// from reaching the atomic backend. -f suppresses only missing-file failures.
for (const flags of [[], ["-v"], ["-fv"]]) {
  test(`trash-put continues after failed operands with flags ${flags.join(" ")}`, async () => {
    const { run, puts } = recordingBackend();
    const result = await run("trash-put", [...flags, "denied", "first", "missing", "last"]);
    assert.deepEqual(puts.map(call => call.path), ["/work/denied", "/work/first", "/work/missing", "/work/last"]);
    assert.deepEqual(result, {
      exitCode: 74,
      stdout: "",
      stderr: "trash-put: denied\n"
        + (flags.length ? "trash-put: trashed 'first'\n" : "")
        + (flags.includes("-fv") ? "" : "trash-put: missing\n")
        + (flags.length ? "trash-put: trashed 'last'\n" : ""),
    });
  });
}

test("trash-put bounds combined failure diagnostics and verbose output", async () => {
  const { run, puts } = recordingBackend();
  const result = await run("trash-put", ["-v", "denied", "first", "missing", "last"], { maxOutputBytes: 50 });
  assert.deepEqual(result, {
    exitCode: 1, stdout: "",
    stderr: "trash-put: denied\ntrash-put: trashed 'first'\ntrash-put: trash output exceeds output limit\n",
  });
  assert.deepEqual(puts.map(call => call.path), ["/work/denied", "/work/first", "/work/missing"]);
});

test("trash-put preserves ordinary operands and option-shaped names after --", async () => {
  const { run, puts } = recordingBackend();
  assert.equal((await run("trash-put", ["file", "/absolute", "--", "--help", "-f", "--trash-dir=x"])).exitCode, 0);
  assert.deepEqual(puts.map(call => call.path), ["/work/file", "/absolute", "/work/--help", "/work/-f", "/work/--trash-dir=x"]);
});

test("trash-put verbosity reports successful operations without treating flags as paths", async () => {
  const { run, puts } = recordingBackend();
  for (const flag of ["-v", "--verbose", "-fv"]) {
    const result = await run("trash-put", [flag, "file"]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("file"));
  }
  assert.equal(puts.length, 3);
  assert.ok(puts.every(call => call.path === "/work/file"));
});

test("trash-put passes the selected trash directory to the supplied backend", async () => {
  const { run, puts } = recordingBackend();
  for (const args of [["--trash-dir=bin", "file"], ["--trash-dir", "/bin", "file"]]) {
    assert.equal((await run("trash-put", args)).exitCode, 0);
  }
  assert.deepEqual(puts, [{ path: "/work/file", directory: "/work/bin" }, { path: "/work/file", directory: "/bin" }]);
});

test("trash-list accepts repeated trash directories and rejects operands and put-only flags", async () => {
  const { run, lists } = recordingBackend();
  const result = await run("trash-list", ["--trash-dir=one", "--trash-dir", "/two"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "2026-12-15 09:08:07 /work/one\n2026-12-15 09:08:07 /two\n");
  assert.deepEqual(lists, ["/work/one", "/two"]);
  for (const args of [["-f"], ["-v"], ["--", "--help"], ["file"]]) {
    assert.equal((await run("trash-list", args)).exitCode, 1);
  }
  assert.equal(lists.length, 2);
});

test("trash options preserve item and output budgets across directories", async () => {
  const { run, puts } = recordingBackend();
  assert.equal((await run("trash-put", ["-v", "a", "b"], { maxItems: 1 })).exitCode, 1);
  assert.deepEqual(puts, []);
  assert.equal((await run("trash-list", ["--trash-dir=a", "--trash-dir=b"], { maxItems: 1 })).exitCode, 1);
  assert.equal((await run("trash-list", ["--trash-dir=a", "--trash-dir=b"], { maxOutputBytes: 30 })).exitCode, 1);
});

for (const name of ["trash-put", "trash-list"]) {
  test(`${name} refuses directory selection before using a filesystem without that capability`, async () => {
    let stderr = "";
    const fs = new Proxy({}, { get() { assert.fail("unexpected filesystem operation"); } });
    const args = ["--trash-dir=/bin", ...(name === "trash-put" ? ["file"] : [])];
    const result = await createTrashCommand({}, name).execute({
      command: name, args, cwd: "/work", env: {}, fs: fs as CommandContext["fs"],
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, name === "trash-put" ? 74 : 1);
    assert.ok(stderr.includes("does not support selecting a trash directory"));
  });
}

test("trash-put force preserves cancellation from the backend", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled");
  const puts: string[] = [];
  const backend: TrashBackend = {
    async put(path) {
      puts.push(path);
      controller.abort(reason);
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
    async list() { return []; },
    async restore() {},
  };
  await assert.rejects(async () => createTrashCommand({ backend }).execute({
    command: "trash-put", args: ["-f", "file", "later"], cwd: "/work", env: {}, fs: {} as CommandContext["fs"],
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  }), error => error === reason);
  assert.deepEqual(puts, ["/work/file"]);
});

// Keep the full option matrix on trash-put; this alias uses the same implementation.
test("trash aliases put options, diagnostics, and item limits", async () => {
  const { run, puts } = recordingBackend();
  assert.deepEqual(await run("trash", ["-fv", "--trash-dir=bin", "missing", "file"]), {
    exitCode: 0, stdout: "", stderr: "trash: trashed 'file'\n",
  });
  assert.deepEqual(puts, [
    { path: "/work/missing", directory: "/work/bin" },
    { path: "/work/file", directory: "/work/bin" },
  ]);
  assert.deepEqual(await run("trash", ["--force", "--verbose", "denied"]), {
    exitCode: 74, stdout: "", stderr: "trash: denied\n",
  });
  assert.deepEqual(await run("trash", ["a", "b"], { maxItems: 1 }), {
    exitCode: 1, stdout: "", stderr: "trash: expected PATH... within item limit\n",
  });
  assert.equal(puts.length, 3);
  const help = await run("trash", ["--help"]);
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: trash [OPTION]... PATH...\n"));
  assert.ok(help.stdout.includes("--force"));
  assert.equal(puts.length, 3);
});

// Recorded trash-cli 0.24.5.26 status: nonexistent files are I/O failures (74).
test("trash-put retains missing-file status after a later operand succeeds", async () => {
  const { run, puts } = recordingBackend();
  assert.deepEqual(await run("trash-put", ["missing", "file"]), {
    exitCode: 74, stdout: "", stderr: "trash-put: missing\n",
  });
  assert.deepEqual(puts.map(call => call.path), ["/work/missing", "/work/file"]);
});
