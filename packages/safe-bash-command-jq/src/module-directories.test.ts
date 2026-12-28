import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 behavior: -L is relative to the invocation cwd, while
// import metadata remains relative to the importing file.
for (const directory of ["libs", "./libs", "/work/libs"]) {
  for (const competing of [false, true]) {
    for (const data of [false, true]) {
      test(`-L ${directory} loads ${data ? "JSON" : "jq"} from cwd (${competing ? "competing" : "missing"} filter-relative library)`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        await mkdirFusePath(fs, "/work/filters/libs", { recursive: true });
        await mkdirFusePath(fs, "/work/libs");
        const source = data ? 'import "value" as $v; $v[0]' : 'include "value"; value';
        const filename = data ? "value.json" : "value.jq";
        await writeFuseFile(fs, "/work/filters/main.jq", new TextEncoder().encode(source));
        await writeFuseFile(fs, `/work/libs/${filename}`, new TextEncoder().encode(data ? '"cwd"' : 'def value: "cwd";'));
        if (competing) await writeFuseFile(fs, `/work/filters/libs/${filename}`, new TextEncoder().encode(data ? '"filter-relative"' : 'def value: "filter-relative";'));
        for (const filter of [["-f", "filters/main.jq"], [source]]) {
          const result = await run(["-nc", "-L", directory, ...filter], "", {}, { fs, cwd: "/work" });
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, '"cwd"\n');
        }
      });
    }
  }
}

for (const search of ["", ' {search:"libs"}', ' {search:"missing"}']) {
  for (const nested of [false, true]) {
    test(`relative -L and metadata keep separate bases (${nested ? "nested module" : "filter file"}, search${search || " absent"})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const origin = nested ? "/work/libs/pkg" : "/work/filters";
      await mkdirFusePath(fs, `${origin}/libs`, { recursive: true });
      await mkdirFusePath(fs, "/work/libs", { recursive: true });
      await writeFuseFile(fs, "/work/libs/inner.jq", new TextEncoder().encode('def value: "cwd";'));
      await writeFuseFile(fs, `${origin}/libs/inner.jq`, new TextEncoder().encode('def value: "metadata";'));
      const source = `include "inner"${search}; ${nested ? 'def outer: value;' : "value"}`;
      await writeFuseFile(fs, `${origin}/main.jq`, new TextEncoder().encode(source));
      const filter = nested ? ['include "pkg/main"; outer'] : ["-f", "filters/main.jq"];
      const result = await run(["-nc", "-Llibs", ...filter], "", {}, { fs, cwd: "/work" });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, search === ' {search:"libs"}' ? '"metadata"\n' : '"cwd"\n');
    });
  }
}
