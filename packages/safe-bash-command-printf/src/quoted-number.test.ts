import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { formatPrintf } from "./index.js";

test("quoted numeric operands use GNU multibyte decoding for integers, floats and timestamps", async () => {
  for (const [hex, code] of [
    ["f4908080", 1114112], ["f888808080", 2097152], ["fc8480808080", 67108864],
    ["fdbfbfbfbfbf", 2147483647], ["eda080", 237], ["f880808080", 248], ["fc8480", 252],
  ] as const) {
    for (const locale of ["C", "C.UTF-8"]) {
      const bytes = Buffer.from("27" + hex, "hex");
      const value = shellValueFromBytes(bytes);
      const argumentValues = createCommandArguments(["%d|%.0f|%(%s)T", value, value, value]);
      const chunks: Uint8Array[] = [];
      const result = await formatPrintf({
        command: "printf", args: argumentValues.args, argumentValues, cwd: "/", env: {LC_ALL: locale, TZ: "UTC0"},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(new Uint8Array()), signal: new AbortController().signal,
        stdout: {async write(bytes) {chunks.push(bytes.slice());}},
        stderr: {async write(bytes) {assert.equal(bytes.length, 0);}},
      });
      const expected = locale === "C" ? bytes[1] : code;
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(chunks).toString(), `${expected}|${expected}|${expected}`, `${locale} ${hex}`);
    }
  }
});
