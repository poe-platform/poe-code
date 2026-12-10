import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBaseCommand, evalSyncBase32 } from "./base.js";

// GNU coreutils 9.11, LC_ALL=C, stdin abcd.
const cases: { value: string; exitCode: number; outputs: Record<string, string> }[] =
  JSON.parse(readFileSync(new URL("./wrap-cases.json", import.meta.url), "utf8"));

for (const item of cases) test(`wrap width ${JSON.stringify(item.value)} matches native`, async () => {
  for (const encoding of ["base64", "base64url", "base32", "base32hex", "base16", "base2msbf", "base2lsbf", "z85"]) {
    for (const command of encoding === "base32" || encoding === "base64" ? ["basenc", encoding] as const : ["basenc"] as const) {
      for (const option of [["-w", item.value], [`-w${item.value}`], [`--wrap=${item.value}`]]) {
        let stdout = "", stderr = "";
        const result = await createBaseCommand(command, Infinity).execute({
          command, ...createCommandArguments([...(command === "basenc" ? [`--${encoding}`] : []), ...option]),
          cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
          stdin: item.exitCode === 0 ? toByteSource("abcd") : { [Symbol.asyncIterator]() { assert.fail("invalid width consumed stdin"); } },
          signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual([result.exitCode, stdout], [item.exitCode === 0 ? 0 : command === "basenc" ? 1 : 2, item.outputs[encoding] ?? ""], `${command} ${encoding} ${option}`);
        assert.equal(stderr.length > 0, item.exitCode !== 0);
      }
    }
  }
});

test("base32 synchronous optimization either matches native wrapping or defers", () => {
  for (const item of cases) {
    for (const args of [["-w", item.value], [`-w${item.value}`], [`--wrap=${item.value}`]]) {
      const output = evalSyncBase32(new TextEncoder().encode("abcd"), args);
      if (output !== undefined) {
        assert.equal(item.exitCode, 0, JSON.stringify(item.value));
        assert.equal(new TextDecoder().decode(output), item.outputs.base32, JSON.stringify(item.value));
      }
    }
  }
});
