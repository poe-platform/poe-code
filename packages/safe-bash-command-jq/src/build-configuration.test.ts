import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

// jq 1.7.1 documents a string binding, with explicit command-line bindings taking precedence.
for (const asyncArguments of [false, true]) {
  test(`build configuration is available to filters and modules (async arguments: ${asyncArguments})`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/value", new TextEncoder().encode("raw"));
    await writeFuseFile(fs, "/main.jq", new TextEncoder().encode("$JQ_BUILD_CONFIGURATION | type"));
    await writeFuseFile(fs, "/build.jq", new TextEncoder().encode("def configuration: $JQ_BUILD_CONFIGURATION;"));
    const prefix = asyncArguments ? ["--rawfile", "value", "/value"] : [];
    for (const args of [
      ["$JQ_BUILD_CONFIGURATION | type"],
      ["-f", "/main.jq"],
      ["-L", "/", 'import "build" as build; build::configuration | type'],
    ]) {
      const result = await run(["-nc", ...prefix, ...args], "", {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '"string"\n');
    }
    const overridden = await run(["-nc", ...prefix, "--arg", "JQ_BUILD_CONFIGURATION", "custom", "-L", "/", 'include "build"; [configuration, $ARGS.named.JQ_BUILD_CONFIGURATION]'], "", {}, { fs });
    assert.equal(overridden.exitCode, 0, overridden.stderr);
    assert.equal(overridden.stderr, "");
    assert.equal(overridden.stdout, '["custom","custom"]\n');
    const next = await run(["-nc", ...prefix, '[$JQ_BUILD_CONFIGURATION, ($ARGS.named | has("JQ_BUILD_CONFIGURATION"))]'], "", {}, { fs });
    assert.equal(next.exitCode, 0, next.stderr);
    assert.equal(next.stderr, "");
    assert.equal(next.stdout, '["safe-bash-command-jq (TypeScript)",false]\n');
  });
}

for (const limit of ["maxOutputBytes", "maxValueBytes"] as const) {
  test(`build configuration retains ${limit}`, async () => {
    const result = await run(["-nc", "$JQ_BUILD_CONFIGURATION"], "", { limits: { [limit]: 1 } });
    assert.equal(result.exitCode, 5);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`${limit} limit exceeded`), result.stderr);
  });
}
