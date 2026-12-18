import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh rejects invalid SSH key types before HTTP", async () => {
  const fs = createMemoryFuseFileSystem();
  const requests: string[] = [];
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    requests.push(`${request.method} ${new URL(request.url).pathname}`);
    return { status: 200, headers: {}, body: new TextEncoder().encode("[]") };
  } }));
  try {
    for (const command of ["gh ssh-key list --type invalid", "gh ssh-key delete 8 --type invalid"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "gh: key type must be authentication or signing\n");
      assert.equal(result.stdout, "");
    }
    assert.deepEqual(requests, []);
    const result = await shell.exec("gh ssh-key delete 8 --type signing");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(requests, ["DELETE /user/ssh_signing_keys/8"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
