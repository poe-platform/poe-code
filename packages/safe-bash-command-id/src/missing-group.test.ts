import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createIdCommand } from "./index.js";

// GNU coreutils 9.7 group-list.c print_group reports unresolved names only
// for -n; id.c print_full omits their parenthesized names without failing.
test("missing VFS group names retain numeric IDs and fail only name requests", async () => {
  const fs = createMemoryFuseFileSystem();
  const passwd = "alice:x:1234:2345::/:/bin/sh\nbob:x:3456:4567::/:/bin/sh\n";
  const group = "staff:x:4567:alice\n";
  await mkdirFusePath(fs, "/etc", { recursive: true });
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode(passwd));
  await writeFuseFile(fs, "/etc/group", new TextEncoder().encode(group));
  for (const [args, stdout, exitCode, stderr] of [
    [["-gn", "alice"], "2345\n", 1, "id: cannot find name for group ID 2345\n"],
    [["-grn", "1234"], "2345\n", 1, "id: cannot find name for group ID 2345\n"],
    [["-Gn", "alice"], "2345 staff\n", 1, "id: cannot find name for group ID 2345\n"],
    [["-Gnz", "alice", "bob"], "2345\0staff\0\0staff\0\0", 1, "id: cannot find name for group ID 2345\n"],
    [["alice"], "uid=1234(alice) gid=2345 groups=2345,4567(staff)\n", 0, ""],
    [["-g", "alice"], "2345\n", 0, ""],
    [["-G", "alice"], "2345 4567\n", 0, ""],
    [["-gn", "bob"], "staff\n", 0, ""],
    [["-gn"], "2345\n", 1, "id: cannot find name for group ID 2345\n"],
    [[], "uid=1234(alice) gid=2345 groups=2345,4567(staff)\n", 0, ""],
  ] as const) {
    let actualOut = "", actualErr = "";
    const result = await createIdCommand({ uid: 1234, gid: 2345 }).execute({
      command: "id", args: createCommandArguments([...args]).args, cwd: "/", env: {}, fs,
      stdin: createBytePipe().readable, signal: new AbortController().signal,
      stdout: { async write(bytes) { actualOut += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { actualErr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout: actualOut, stderr: actualErr },
      { exitCode, stdout, stderr }, args.join(" "));
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/etc/passwd")), passwd);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/etc/group")), group);
});
