import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {opensslCommands} from "../../src/commands/openssl/index.js";

test("pinned openssl preserves multivalued subjects through the shell", async () => {
  const shell = new Shell({fs: createMemoryFuseFileSystem()}).use(opensslCommands());
  try {
    const created = await shell.exec("openssl req -new -x509 -newkey ec:prime256v1 -subj '/UID=123+CN=Name/O=Example' -out /cert");
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(created.stdout, "");
    const shown = await shell.exec("openssl x509 -in /cert -noout -subject -issuer");
    assert.equal(shown.exitCode, 0, shown.stderr);
    assert.equal(shown.stderr, "");
    assert.equal(shown.stdout, "subject=CN=Name+UID=123, O=Example\nissuer=CN=Name+UID=123, O=Example\n");
  } finally {
    await shell.dispose();
  }
});
