import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./multiline-key-cases.json" with {type: "json"};

// Captured from Mike yq 4.54.3; check both presentation bytes and reparsed values.
for (const c of cases) test(`yq multiline keys: ${c.args.join(" ")} ${c.input.split("\n")[0]}`, async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/doc.yml", new TextEncoder().encode(c.input));
  let input = c.input;
  const runs: {args: string[]; expected: (string | number)[]}[] = [
    {args: ["-i", ...c.args, "/doc.yml"], expected: [0, "", ""]},
    {args: c.args, expected: c.expected},
    {args: ["-ojson", "-I0", "."], expected: [0, c.json, ""]},
  ];
  for (const {args, expected} of runs) {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs.fuse!,
      stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], expected);
    if (args[0] === "-i") {
      input = new TextDecoder().decode(await fs.readFile("/doc.yml"));
      assert.equal(input, c.expected[1]);
    } else input = stdout;
  }
});
