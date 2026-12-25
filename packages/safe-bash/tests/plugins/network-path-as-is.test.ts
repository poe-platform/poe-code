import assert from "node:assert/strict";
import test from "node:test";
import { run, server } from "../commands/network/helpers.js";

test("Node sends the authorized request target without removing dot segments", async t => {
  const http = await server();
  t.after(() => http.close());
  const authorized: string[] = [];
  const result = await run(["--path-as-is", `${http.origin}/a/../echo?x=/../`], {
    options: { authorize: request => { authorized.push(request.url); return new URL(request.url).origin === http.origin; } },
  });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  const body = JSON.parse(result.stdout.toString());
  assert.equal(body.path, "/a/../echo?x=/../");
  assert.equal(http.requests[0]!.path, body.path);
  assert.deepEqual(authorized, [http.origin + body.path]);
});
