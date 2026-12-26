import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./ini-output-cases.json" with { type: "json" };

// Output bytes and independent INI readbacks recorded from Mike Farah yq 4.54.3.
for (const item of cases) for (const route of ["stdin", "file", "inplace"]) test(`INI output: ${item.name} (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    if (route !== "stdin") await writeFuseFile(fs, "/input.json", new TextEncoder().encode(item.input));
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments([
        "-p=json", "-o=ini", ...(route === "inplace" ? ["-i"] : []), ".", route === "stdin" ? "-" : "/input.json",
      ]),
      cwd: "/", env: {}, fs, stdin: toByteSource(route === "stdin" ? item.input : ""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual([result.exitCode, Buffer.concat(stdout).toString(), Buffer.concat(stderr).toString()], [0, route === "inplace" ? "" : item.stdout, ""]);
    if (route !== "stdin") assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.json")), route === "inplace" ? item.stdout : item.input);
  } finally { await fs.destroy(); }
});
