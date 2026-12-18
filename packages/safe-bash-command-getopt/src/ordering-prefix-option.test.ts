import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";

// util-linux formats short arguments using the first match in the original
// optstring, including its ordering prefix, while parsing skips that prefix.
for (const [specification, parameters, expected] of [
  ["+a+:", ["-+", "value"], " -+ --"],
  ["+a+:", ["-a+value", "tail"], " -a -+ -- 'tail'"],
  ["-a-:", ["-a-", "value", "tail"], " -a -- 'tail' --"],
  ["-a-:", ["-a-value", "tail"], " -a -- 'tail' --"],
  ["+a+::", ["-+value"], " -+ --"],
  ["+a+::", ["-+"], " -+ --"],
  ["+:a+:", ["-+", "value"], " -+ 'value' --"],
  ["a:", ["-a", "value"], " -a 'value' --"],
  ["a:", ["-avalue"], " -a 'value' --"],
  ["a::", ["-a"], " -a '' --"],
] as const) {
  test(`getopt formats ${specification} ${parameters.join(" ")} from the original optstring`, async () => {
    const args = ["-o", specification, "--", ...parameters];
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createGetoptCommand().execute({
      command: "getopt", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
    assert.equal(evalSyncGetopt(args, {}), stdout.slice(0, -1));
  });
}
