import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

// Exact output recorded from Mike yq 4.54.3 with -p=ini -o=json -I=0 '.'.
const cases = [
  ["reopened", "[group]\na=1\n[group]\nb=2\n", '{"group":{"a":"1","b":"2"}}\n'],
  ["interleaved", "[one]\na=1\n[two]\nb=2\n[one]\nc=3\n", '{"one":{"a":"1","c":"3"},"two":{"b":"2"}}\n'],
  ["empty reopen", "[one]\na=1\n[one]\n", '{"one":{"a":"1"}}\n'],
  ["duplicate keys", "[one]\na=1\nb=2\n[one]\na=3\nc=4\n", '{"one":{"a":"3","b":"2","c":"4"}}\n'],
  ["distinct", "[one]\na=1\n[two]\nb=2\n", '{"one":{"a":"1"},"two":{"b":"2"}}\n'],
  ["prototype names", "[__proto__]\na=1\n[constructor]\nx=2\n[__proto__]\nb=3\n", '{"__proto__":{"a":"1","b":"3"},"constructor":{"x":"2"}}\n'],
] as const;

for (const [name, input, expected] of cases) {
  for (const mode of ["stdin", "file", "inplace"] as const) {
    test(`yq INI ${name} sections via ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (mode !== "stdin") await writeFuseFile(fs, "/input.ini", new TextEncoder().encode(input));
        let stdout = "", stderr = "";
        const result = await createYqCommand().execute({
          command: "yq",
          ...createCommandArguments(["-p=ini", "-o=json", "-I=0", ...(mode === "inplace" ? ["-i"] : []), ".", mode === "stdin" ? "-" : "/input.ini"]),
          cwd: "/", env: {}, fs, stdin: toByteSource(mode === "stdin" ? input : ""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual([result.exitCode, stdout, stderr], [0, mode === "inplace" ? "" : expected, ""]);
        if (mode !== "stdin") assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.ini")), mode === "inplace" ? expected : input);
      } finally { await fs.destroy(); }
    });
  }
}
