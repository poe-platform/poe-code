import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

test("jq preserves the published engine's explicit path length boundary", async () => {
  // Recorded jq 1.8.2 results, including null traversal at the accepted boundary.
  const result = await run(["-c", `[
    (try getpath([range(10000) | 0]) catch .),
    (try getpath([range(10001) | 0]) catch .),
    (try delpaths([[range(10000) | 0]]) catch .),
    (try delpaths([[range(10001) | 0]]) catch .)
  ]`], "null");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '[null,"Path too deep",null,"Path too deep"]\n');
});
