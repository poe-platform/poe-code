import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./float-tag-cases.json" with {type: "json"};

// Expected bytes captured from Mike yq 4.54.3.
for (const item of cases) test(`yq explicit float tag: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, item.stdout, ""]);
});

test("yq saved explicit floats retain their tags and numeric types", async () => {
  for (const item of cases.filter(item => item.args.at(-1) === ".c = 3")) for (const mode of ["inplace", "split"]) {
    const fs = createMemoryFileSystem();
    await fs.writeFile("/data.yaml", new TextEncoder().encode(item.input));
    const path = mode === "inplace" ? "/data.yaml" : "/piece.yml";
    for (const [args, expected] of [
      [[...(mode === "inplace" ? ["-i"] : ["-s", '"piece"']), ".c = 3", "/data.yaml"], ""],
      [["-ojson", "-I0", "[.a,.b] | map(type)", path], '["!!float","!!float"]\n'],
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments([...args]),
        cwd: "/", env: {}, fs: fs.fuse!, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""], `${item.name} ${mode}`);
    }
    assert.equal(new TextDecoder().decode(await fs.readFile(path)), item.stdout, `${item.name} ${mode}`);
  }
});

