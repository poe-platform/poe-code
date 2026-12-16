import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, createCommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { createIdCommand } from "./index.js";

async function run(command: CommandDefinition, args: string[], fs = createMemoryFuseFileSystem()) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "id", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: createBytePipe().readable, signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU coreutils 9.7, "Disambiguating names and IDs": an exact name wins
// over a numeric UID; a leading '+' skips name lookup and forces a numeric UID.
test("numeric usernames take precedence over earlier UIDs across account sources", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc", { recursive: true });
  const passwd = "alice:x:42:42::/:/bin/sh\n42:x:2000:2100::/:/bin/sh\nbob:x:43:43::/:/bin/sh\n";
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode(passwd));
  const command = createIdCommand({ accounts: [{ uid: 3000, gid: 3100, user: "43", group: "staff" }] });
  for (const [spec, stdout] of [["42", "2000\n"], ["43", "3000\n"], ["alice", "42\n"], ["2000", "2000\n"]]) {
    assert.deepEqual(await run(command, ["-u", spec!], fs), { exitCode: 0, stdout, stderr: "" });
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/etc/passwd")), passwd);
});

test("plus-prefixed UIDs bypass even exact plus-prefixed account names", async () => {
  const command = createIdCommand({ accounts: [
    { uid: 2000, gid: 2100, user: "42", group: "staff" },
    { uid: 3000, gid: 3100, user: "+42", group: "admins" },
    { uid: 42, gid: 420, user: "alice", group: "users" },
  ] });
  for (const [args, stdout] of [
    [["-un", "+42"], "alice\n"],
    [["-u", "+00042"], "42\n"],
    [["-g", "+42"], "420\n"],
    [["-un", "+0"], "root\n"],
    [["-u", "42"], "2000\n"],
    [["-un", "00042"], "alice\n"],
  ] as const) {
    assert.deepEqual(await run(command, [...args]), { exitCode: 0, stdout, stderr: "" });
  }
});

test("invalid or missing forced UIDs fail while subsequent operands still print", async () => {
  const command = createIdCommand({ accounts: [{ uid: 42, gid: 42, user: "+alice", group: "users" }] });
  for (const spec of ["+", "++42", "+alice", "+4.2", "+4e2", "+9007199254740992", "+99999"]) {
    assert.deepEqual(await run(command, ["-u", spec, "root"]), {
      exitCode: 1, stdout: "0\n", stderr: `id: '${spec}': no such user\n`,
    });
  }
});
