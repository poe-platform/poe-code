import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function run(args: string[], configuration: LsCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const names = ["z", ".hidden", "a", "m"];
  let opened = 0, released = 0;
  const opendir = fs.opendir, releasedir = fs.releasedir;
  fs.opendir = async (...args) => { opened++; return opendir(...args); };
  fs.releasedir = async (...args) => { released++; return releasedir(...args); };
  delete fs.readdirChild;
  fs.readdir = async (_ino, _handle, offset) => ({
    entries: names.slice(Number(offset), Number(offset) + 2).map((name, index) => ({
      name: new TextEncoder().encode(name), type: "file" as const,
      nextOffset: offset + BigInt(index + 1),
    })),
    eof: offset + 2n >= BigInt(names.length),
  });
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args, fs, cwd: "/", env: { LC_ALL: "C" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(opened, 1);
  assert.equal(released, opened, "directory handle released on success and failure");
  return { ...result, stdout, stderr };
}

// GNU ls documents -U/--sort=none as directory order; -f also includes hidden
// entries. Supply a non-lexical, paginated provider order instead of depending
// on a host filesystem's enumeration order.
for (const [args, stdout] of [
  [["-U"], "z\na\nm\n"],
  [["--sort=none"], "z\na\nm\n"],
  [["-Ur"], "z\na\nm\n"],
  [["-f"], ".\n..\nz\n.hidden\na\nm\n"],
  [["-fr"], ".\n..\nz\n.hidden\na\nm\n"],
  [[], "a\nm\nz\n"],
  [["-r"], "z\nm\na\n"],
  [["-a"], ".\n..\n.hidden\na\nm\nz\n"],
] as const) test(`directory enumeration preserves ${args.join(" ") || "default name sorting"}`, async () => {
  assert.deepEqual(await run([...args]), { exitCode: 0, stdout, stderr: "" });
});

for (const flag of ["-U", "-f"]) test(`${flag} retains directory entry limits`, async () => {
  const result = await run([flag], { limits: { maxDirectoryEntries: 3 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
});
