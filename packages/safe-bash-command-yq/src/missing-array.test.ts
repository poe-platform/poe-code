import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./missing-array-cases.json" with {type: "json"};

// Recorded with Mike Farah yq 4.54.3; no native executable is used in tests.
for (const item of cases) for (const mode of ["eval", "eval-all"] as const) {
  for (const route of ["file", "stdin"]) {
    test(`yq missing array ${mode} ${route}: ${item.expression} on ${JSON.stringify(item.input)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let stdout = "", stderr = "", live = 0;
      const bytes = new TextEncoder().encode(item.input);
      try {
        await writeFuseFile(fs, "/a.yml", bytes);
        const result = await createYqCommand().execute({
          command: "yq", ...createCommandArguments([mode, "-o=json", "-I=0", item.expression, route === "file" ? "/a.yml" : "-"]),
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: toByteSource(route === "stdin" ? item.input : ""),
          memoryBudget: {reserve(size) {live += size; return () => {live -= size;};}},
          stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
          stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}},
        });
        assert.deepEqual({stdout, stderr, exitCode: result.exitCode}, {stdout: item[mode], stderr: "", exitCode: 0});
        assert.deepEqual(await readFuseFile(fs, "/a.yml"), bytes);
        assert.equal(live, 0);
      } finally {await fs.destroy();}
    });
  }
}
