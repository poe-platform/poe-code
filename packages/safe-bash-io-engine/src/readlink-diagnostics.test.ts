import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { UsageError } from "safe-bash-contracts/diagnostics";
import { diagnostic } from "./internal.js";
import { gnuInformationSync } from "./gnu-information.js";

// GNU readlink uses quotef(original operand) and strerror(errno) (coreutils 9.10
// readlink.c). These C/C.UTF-8 outputs were also recorded with coreutils 9.4.
for (const [operand, quoted] of [
  ["./missing", "./missing"], ["a b", "'a b'"], ["a:b", "'a:b'"],
  ["a=b", "'a=b'"], ["~name", "'~name'"], ["a~b", "a~b"],
  ["a,b", "a,b"], ["missing'file", '"missing\'file"'],
  ["missing\nfile", "'missing'$'\\n''file'"], ["", "''"],
] as const) {
  test(`readlink quotes ${JSON.stringify(operand)} as GNU does`, async () => {
    assert.equal(await render(new FsError("ENOENT", { path: operand }), { LC_ALL: "C" }),
      `readlink: ${quoted}: No such file or directory\n`);
  });
}

for (const [env, quoted] of [
  [{ LANG: "C.UTF-8" }, "é"],
  [{ LANG: "en_US.UTF-8" }, "é"],
  [{ LANG: "en_US.utf8" }, "é"],
  [{ LANG: "C", LC_CTYPE: "C.utf8" }, "é"],
  [{ LANG: "C.UTF-8", LC_CTYPE: "C" }, "''$'\\303\\251'"],
  [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8" }, "''$'\\303\\251'"],
  [{ LC_ALL: "", LC_CTYPE: "C.UTF-8" }, "é"],
] as const) {
  test(`readlink quoting respects locale precedence ${JSON.stringify(env)}`, async () => {
    assert.equal(await render(new FsError("ENOENT", { path: "é" }), env),
      `readlink: ${quoted}: No such file or directory\n`);
  });
}

for (const [code, message] of [
  ["EINVAL", "Invalid argument"], ["ENOTDIR", "Not a directory"],
  ["EACCES", "Permission denied"], ["ELOOP", "Too many levels of symbolic links"],
  ["EIO", "Input/output error"], ["ENAMETOOLONG", "File name too long"],
] as const) {
  test(`readlink formats ${code} without internal errno or syscall details`, async () => {
    assert.equal(await render(new FsError(code, { path: "file", syscall: "lookup" })),
      `readlink: file: ${message}\n`);
  });
}

test("readlink usage errors append the GNU help hint without changing other commands", async () => {
  assert.equal(await render(new UsageError("missing operand")),
    "readlink: missing operand\nTry 'readlink --help' for more information.\n");
  assert.equal(await render(new UsageError("missing operand"), {}, "basename"), "basename: missing operand\n");
  const limit = new FsError("EFBIG", { message: "argument byte limit exceeded" });
  assert.equal(await render(limit), `readlink: ${limit.message}\n`);
});

test("readlink help describes every supported diagnostic flag", () => {
  const help = gnuInformationSync("readlink", ["--help"])!;
  for (const option of ["-q, --quiet", "-s, --silent", "-v, --verbose"]) {
    assert.ok(help.includes(option), option);
    assert.equal(gnuInformationSync("readlink", [option.slice(0, 2), "--help"]), help);
  }
  assert.ok(help.includes("suppress most error messages"));
  assert.ok(help.includes("report error messages"));
  assert.ok(help.includes("POSIXLY_CORRECT"));
});

test("realpath shares GNU path and usage diagnostics", async () => {
  assert.equal(await render(new FsError("ENOENT", { path: "/resolved/missing" }), {}, "realpath", "./missing name"),
    "realpath: './missing name': No such file or directory\n");
  assert.equal(await render(new UsageError("missing operand"), {}, "realpath"),
    "realpath: missing operand\nTry 'realpath --help' for more information.\n");
});

async function render(error: unknown, env: Record<string, string> = {}, command = "readlink", operand?: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  const context: CommandContext = {
    command, args: [], cwd: "/", env, fs, stdin: toByteSource(""),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  };
  try { await diagnostic(context, error, operand); return stderr; }
  finally { await fs.destroy(); }
}
