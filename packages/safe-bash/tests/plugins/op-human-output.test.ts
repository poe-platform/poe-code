import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { createObjectBackend, opCommands } from "../../src/commands/op/index.js";

test("pinned op displays short and long item lists through the shell", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(opCommands({ backend: createObjectBackend({
    vaults: [{ id: "vault", name: "Demo" }],
    items: [{ id: "item", title: "Example", vault: { id: "vault" }, category: "LOGIN", favorite: true,
      created_at: "2024-01-02T03:04:05Z", updated_at: "2024-02-03T16:05:06Z",
      fields: [{ id: "password", type: "CONCEALED", value: "synthetic-secret" }] }],
  }) }));
  try {
    const short = await shell.exec("op item list --iso-timestamps");
    assert.equal(short.exitCode, 0, short.stderr);
    assert.equal(short.stdout, "ID      TITLE      VAULT    EDITED\nitem    Example    Demo     2024-02-03T16:05:06Z\n");
    const long = await shell.exec("op item list --long --iso-timestamps");
    assert.equal(long.exitCode, 0, long.stderr);
    assert.equal(long.stdout, "ID      TITLE      FAVORITE    VAULT    CATEGORY    CREATED                 EDITED\nitem    Example    true        Demo     LOGIN       2024-01-02T03:04:05Z    2024-02-03T16:05:06Z\n");
    const read = await shell.exec("op read op://Demo/Example/password");
    assert.equal(read.exitCode, 0, read.stderr);
    assert.equal(read.stdout, "synthetic-secret\n");
    const invalid = await shell.exec("op vault create Unwanted --cache");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "op: --cache is not supported by the object backend\n");
  } finally { await shell.dispose(); }
});
