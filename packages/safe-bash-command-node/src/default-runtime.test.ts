import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFileSystem, toByteSource } from "@poe-code/safe-fs/core";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { defaultNodeCommand } from "./commands/node/default-runtime.js";

test("the default SafeJS runtime reads and mutates the supplied native filesystem", async () => {
  const memory = createMemoryFileSystem();
  await memory.mkdir("/work");
  await memory.writeFile("/work/input", new TextEncoder().encode("before"));
  const fs = memory.fuse!;
  for (const name of ["readFile", "writeFile", "stat", "open"] as const) {
    Object.defineProperty(memory, name, { value() { throw new Error("legacy filesystem called"); } });
  }
  let stdout = "", stderr = "";
  const result = await defaultNodeCommand.execute({
    command: "node", args: ["-e", 'const fs = require("fs"); fs.writeFileSync("output", fs.readFileSync("input", "utf8") + ":guest"); console.log(fs.readFileSync("output", "utf8"));'],
    fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "before:guest\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "before:guest");
  await fs.destroy();
});
