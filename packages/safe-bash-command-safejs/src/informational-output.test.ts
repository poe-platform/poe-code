import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createSafeJsCommands } from "./runtime.js";

for (const kind of ["help", "output"] as const) {
  for (const text of ["HELP\n", "Hé😀\n"]) {
    const length = Buffer.byteLength(text);
    for (const maxOutputBytes of [0, length - 1, length, undefined]) {
      test(`${kind} respects byte quota ${maxOutputBytes ?? "unlimited"} for ${JSON.stringify(text)}`, async () => {
        const stdout: Uint8Array[] = [];
        const stderr: Uint8Array[] = [];
        const [command] = createSafeJsCommands({ limits: maxOutputBytes === undefined ? {} : { maxOutputBytes } }, {
          name: "safejs", description: "", help: text,
          invocation: () => ({ file: "/missing.js", args: [], print: false, help: kind === "help",
            ...(kind === "output" ? { output: text } : {}) }),
          prepare: () => assert.fail("informational output must not prepare a program"),
        });
        assert(command);
        const result = await command.execute({
          command: "safejs", args: [kind === "help" ? "--help" : "--version"],
          fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { [Symbol.asyncIterator]() { assert.fail("informational output must not read stdin"); } },
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        const exceeded = maxOutputBytes !== undefined && maxOutputBytes < length;
        assert.equal(result.exitCode, exceeded ? 124 : 0);
        assert.equal(Buffer.concat(stdout).toString(), exceeded ? "" : text);
        assert.equal(Buffer.concat(stderr).toString(), exceeded ? "safejs: SafeJS command limit exceeded: maxOutputBytes\n" : "");
      });
    }
  }
}
