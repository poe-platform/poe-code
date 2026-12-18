import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir/sub", { recursive: true });
  await writeFuseFile(fs, "/dir/run", new Uint8Array());
  await setattrFusePath(fs, "/dir/run", { mode: 0o755 });
  await symlinkFusePath(fs, "run", "/dir/link");
  await symlinkFusePath(fs, "dir", "/dir-link");
  return fs;
}

async function list(fs: FuseFileSystem, args: string[], configuration: LsCommandsOptions = {}, signal = new AbortController().signal) {
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args, fs, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" },
    stdin: toByteSource(""), signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU coreutils 9.7 ls.c: when_args/when_types and case 'F'.
for (const [modes, stdout] of [
  [["always", "yes", "force", "al", "y", "f"], "link@\nrun*\nsub/\n"],
  [["never", "no", "none", "n", "auto", "tty", "if-tty", "au", "t", "i"], "link\nrun\nsub\n"],
] as const) {
  for (const mode of modes) test(`ls --classify=${mode} selects indicators for a nonterminal sink`, async () => {
    assert.deepEqual(await list(await fixture(), [`--classify=${mode}`, "/dir"]), { exitCode: 0, stdout, stderr: "" });
  });
}

test("bare classify and short F classify entries and preserve operand directory links", async () => {
  const fs = await fixture();
  for (const option of ["--classify", "-F", "--classify=always", "--classi=always"]) {
    assert.deepEqual(await list(fs, [option, "/dir"]), { exitCode: 0, stdout: "link@\nrun*\nsub/\n", stderr: "" });
    assert.deepEqual(await list(fs, [option, "/dir-link"]), { exitCode: 0, stdout: "/dir-link@\n", stderr: "" });
  }
  assert.deepEqual(await list(fs, ["--classify=auto", "/dir-link"]), { exitCode: 0, stdout: "link\nrun\nsub\n", stderr: "" });
});

test("classify modes preserve GNU indicator option order", async () => {
  const fs = await fixture();
  for (const mode of ["none", "auto"]) {
    for (const args of [["-F", `--classify=${mode}`], [`--classify=${mode}`, "-F"], [`--classify=${mode}`, "--classify"], ["--classify=always", `--classify=${mode}`]]) {
      assert.deepEqual(await list(fs, [...args, "/dir"]), { exitCode: 0, stdout: "link@\nrun*\nsub/\n", stderr: "" });
    }
    assert.deepEqual(await list(fs, ["-p", `--classify=${mode}`, "/dir"]), { exitCode: 0, stdout: "link\nrun\nsub/\n", stderr: "" });
    assert.deepEqual(await list(fs, ["--file-type", `--classify=${mode}`, "/dir"]), { exitCode: 0, stdout: "link@\nrun\nsub/\n", stderr: "" });
  }
  for (const [args, stdout] of [
    [["--classify=always", "-p"], "link\nrun\nsub/\n"],
    [["-p", "--classify=always"], "link@\nrun*\nsub/\n"],
    [["--classify=always", "--indicator-style=none"], "link\nrun\nsub\n"],
    [["--indicator-style=none", "--classify=always"], "link@\nrun*\nsub/\n"],
  ] as const) assert.deepEqual(await list(fs, [...args, "/dir"]), { exitCode: 0, stdout, stderr: "" });
});

test("classify rejects invalid and ambiguous modes before filesystem access", async () => {
  const fs = await fixture();
  fs.lookup = async () => { assert.fail("invalid modes must not access paths"); };
  for (const mode of ["sometimes", "ALWAYS", "", "a"]) {
    const result = await list(fs, [`--classify=${mode}`, "/dir"]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`${mode === "a" || mode === "" ? "ambiguous" : "invalid"} argument '${mode}' for '--classify'`), result.stderr);
  }
});

test("classify only accepts an attached optional argument and respects double dash", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/none", new Uint8Array());
  await writeFuseFile(fs, "/--classify=always", new Uint8Array());
  assert.deepEqual(await list(fs, ["--classify", "none"]), { exitCode: 0, stdout: "none\n", stderr: "" });
  assert.deepEqual(await list(fs, ["--", "--classify=always"]), { exitCode: 0, stdout: "--classify=always\n", stderr: "" });
});

test("inactive classify modes do not fetch executable metadata", async () => {
  const fs = await fixture();
  const lookup = fs.lookup;
  delete fs.statChild;
  delete fs.statChildren;
  fs.lookup = async (...args) => {
    assert.notEqual(new TextDecoder().decode(args[1]), "run", "entry metadata is unnecessary");
    return lookup(...args);
  };
  for (const mode of ["none", "auto"]) {
    assert.deepEqual(await list(fs, [`--classify=${mode}`, "/dir"]), { exitCode: 0, stdout: "link\nrun\nsub\n", stderr: "" });
  }
});

test("classify modes preserve directory and output limits", async () => {
  const fs = await fixture();
  for (const mode of ["always", "none", "auto"]) {
    for (const limits of [{ maxDirectoryEntries: 1 }, { maxOutputBytes: 1 }]) {
      const result = await list(fs, [`--classify=${mode}`, "/dir"], { limits });
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("EFBIG"), result.stderr);
    }
  }
});

test("classify preserves cancellation during executable metadata lookup", async () => {
  const fs = await fixture(), controller = new AbortController();
  const lookup = fs.lookup;
  delete fs.statChild;
  delete fs.statChildren;
  const reason = new Error("cancel classification");
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    if (new TextDecoder().decode(args[1]) === "run") controller.abort(reason);
    return entry;
  };
  await assert.rejects(list(fs, ["--classify=always", "/dir"], {}, controller.signal), error => error === reason);
});
