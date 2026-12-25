import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { collectBytes, toByteSource } from "../../src/contracts/index.js";
import { wgetCommands } from "../../src/commands/wget/index.js";

test("bundled wget rewrites an explicit PATCH to GET after HTTP 303", async t => {
  const requests: { method: string; body: string }[] = [];
  const authorized: string[] = [];
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(wgetCommands({
    authorize: request => { authorized.push(request.method); return true; },
    transport: async request => {
      requests.push({
        method: request.method,
        body: request.body ? new TextDecoder().decode(await collectBytes(request.body, { maxBytes: 1024 })) : "",
      });
      return {
        status: requests.length === 1 ? 303 : 200, statusText: "OK",
        headers: requests.length === 1 ? [["Location", "/echo"]] : [],
        body: toByteSource("done"), async dispose() {},
      };
    },
  }));
  t.after(() => shell.dispose());
  const result = await shell.exec("wget --tries=1 --method=PATCH --body-data=payload -O - https://example.test/start");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "done");
  assert.deepEqual(requests, [{ method: "PATCH", body: "payload" }, { method: "GET", body: "" }]);
  assert.deepEqual(authorized, ["PATCH", "GET"]);
});
