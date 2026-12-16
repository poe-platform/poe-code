import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { command } from "./index.js";

const hash = "d41d8cd98f00b204e9800998ecf8427e";
// Recorded GNU coreutils diagnostics (C locale), checked against 9.7 digest.c.
async function run(args: string[], input = "", files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    for (const [name, content] of Object.entries(files)) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(content));
    const result = await command("md5sum", "md5", Infinity).execute({
      command: "md5sum", args, cwd: "/", env: {}, fs, stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const [args, message] of [
  [["--invalid"], "unrecognized option '--invalid'"],
  [["-bx"], "invalid option -- 'x'"],
  [["--check=yes"], "option '--check' doesn't allow an argument"],
  [["--tag", "--text"], "--tag does not support --text mode"],
  [["--tag", "-c"], "the --tag option is meaningless when verifying checksums"],
  [["-cz"], "the --zero option is not supported when verifying checksums"],
  [["-cb"], "the --binary and --text options are meaningless when verifying checksums"],
  [["-ct"], "the --binary and --text options are meaningless when verifying checksums"],
  ...["ignore-missing", "status", "warn", "quiet", "strict"].map(option => [
    [`--${option}`], `the --${option} option is meaningful only when verifying checksums`,
  ]),
] as [string[], string][]) {
  test(`md5sum option diagnostic: ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args, "unread input"), {
      exitCode: 1, stdout: "",
      stderr: `md5sum: ${message}\nTry 'md5sum --help' for more information.\n`,
    });
  });
}

test("md5sum accepts text before tag and ordinary binary output", async () => {
  assert.deepEqual(await run(["--text", "--tag"]), { exitCode: 0, stdout: `MD5 (-) = ${hash}\n`, stderr: "" });
  assert.deepEqual(await run(["-b"]), { exitCode: 0, stdout: `${hash} *-\n`, stderr: "" });
});

for (const count of [1, 2]) {
  test(`md5sum verification warning plurals: ${count}`, async () => {
    const manifest = `${hash}  good\n` + `bad\n${hash}  changed\n${hash}  missing file\n`.repeat(count);
    assert.deepEqual(await run(["-c"], manifest, { good: "", changed: "changed" }), {
      exitCode: 1,
      stdout: "good: OK\n" + "changed: FAILED\nmissing file: FAILED open or read\n".repeat(count),
      stderr: "md5sum: 'missing file': No such file or directory\n".repeat(count)
        + `md5sum: WARNING: ${count} ${count === 1 ? "line is" : "lines are"} improperly formatted\n`
        + `md5sum: WARNING: ${count} listed file${count === 1 ? "" : "s"} could not be read\n`
        + `md5sum: WARNING: ${count} computed checksum${count === 1 ? "" : "s"} did NOT match\n`,
    });
  });
}

for (const [name, quoted] of [
  ["sums", "sums"], ["sums list", "'sums list'"], ["sums:list", "'sums:list'"],
  ["sums'list", '"sums\'list"'], ["sums\nlist", "'sums'$'\\n''list'"],
  ["-", "'standard input'"],
]) {
  test(`md5sum malformed manifest diagnostic: ${JSON.stringify(name)}`, async () => {
    assert.deepEqual(await run(["-cw", name!], "bad\n", { [name!]: "bad\n" }), {
      exitCode: 1, stdout: "",
      stderr: `md5sum: ${quoted}: 1: improperly formatted MD5 checksum line\n`
        + `md5sum: ${quoted}: no properly formatted checksum lines found\n`,
    });
  });
}

test("md5sum no-file-verified diagnostic quotes the manifest", async () => {
  assert.deepEqual(await run(["-c", "--ignore-missing", "sums list"], "", { "sums list": `${hash}  missing\n` }), {
    exitCode: 1, stdout: "", stderr: "md5sum: 'sums list': no file was verified\n",
  });
});

test("md5sum quiet/status preserve verification status and output", async () => {
  const manifest = `${hash}  good\nbad\n${hash}  changed\n`;
  assert.deepEqual(await run(["-c", "--status"], manifest, { good: "", changed: "changed" }), {
    exitCode: 1, stdout: "", stderr: "",
  });
  assert.deepEqual(await run(["-c", "--quiet"], `${hash}  good\n`, { good: "" }), {
    exitCode: 0, stdout: "", stderr: "",
  });
});
