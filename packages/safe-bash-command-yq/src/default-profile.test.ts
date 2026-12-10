import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, createYqCommands, yqCommands } from "./index.js";

for (const factory of [() => createYqCommand(), () => createYqCommands()[0]!, () => {
  const commands = new CommandRegistry();
  yqCommands().setup({ commands, use() { assert.fail("unexpected middleware"); }, registerFileSystem() { assert.fail("unexpected filesystem"); } });
  return commands.get("yq")!;
}]) {
  test(`default yq factory supports native flags: ${factory.toString()}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const encoder = new TextEncoder(), decoder = new TextDecoder();
    await writeFuseFile(fs, "/data.yaml", encoder.encode("a: 1\nb: hello\n"));
    await writeFuseFile(fs, "/a.yml", encoder.encode("a: 1\n"));
    await writeFuseFile(fs, "/b.yml", encoder.encode("b: 2\n"));
    for (const [args, input, expected, status] of [
      [['.a as $v | {"k": $v}'], "a: x\n", "k: x\n", 0],
      [["-o=json", "-I=0", ".[] as $x | $x + 1"], "[1,2]\n", "2\n3\n", 0],
      [["-o=json", "-I=0", "10 as $x | [(2 as $x | $x), $x]"], "{}\n", "[2,10]\n", 0],
      [[".[] as $x ireduce (0; . + $x)"], "[1,2,3]\n", "6\n", 0],
      [[".[] as $x ireduce (42; . + $x)"], "[]\n", "42\n", 0],
      [[".a as $x | .b + $x"], "a: 2\nb: 3\n", "5\n", 0],
      [["-o=json", "-I=0", "2 as $x | sort_by(. * $x)"], "[3,1,2]\n", "[1,2,3]\n", 0],
      [["$missing"], "a: 1\n", "", 0],
      [["ea", ". as $item ireduce ({}; . * $item)", "/a.yml", "/b.yml"], "", "a: 1\nb: 2\n", 0],
      [["-n", "-o=json", "-I=0", '{"a": 1, "b": "two"}'], "", '{"a":1,"b":"two"}\n', 0],
      [["-o=json", "-I=0", '{"name": .name, "count": .count}'], "name: poe-code\ncount: 5\n", '{"name":"poe-code","count":5}\n', 0],
      [["-o=json", "-I=0", '{"foo": .foo}'], "foo: value\n", '{"foo":"value"}\n', 0],
      [["-o=json", "-I=0", '{"foo": .foo, "missing": .missing, "nested": {"foo": .foo}, "quoted": .foo}'], "foo: value\n", '{"foo":"value","missing":null,"nested":{"foo":"value"},"quoted":"value"}\n', 0],
      [[".b", "/data.yaml"], "", "hello\n", 0],
      [["-e", ".enabled == false"], "enabled: false\n", "true\n", 0],
      [["-o=json", "-I=0", ".items"], "items: [1, 2]\n", "[1,2]\n", 0],
      [["-i", ".a = 2", "/data.yaml"], "", "", 0],
      [[".a", "/data.yaml"], "", "2\n", 0],
      [["-n", ".a = 1"], "", "a: 1\n", 0],
      [["-p=yaml", "-o=json", "."], "a: 1\n", '{\n  "a": 1\n}\n', 0],
      [["-pyaml", "-ojson", "."], "a: 1\n", '{\n  "a": 1\n}\n', 0],
      [["-p=toml", "-o=json", "."], "a = 1\n", '{\n  "a": 1\n}\n', 0],
      [["-ptoml", "-ojson", "."], "a = 1\n", '{\n  "a": 1\n}\n', 0],
      [["-p=yaml", "-o=yaml", "."], "a: 1\n", "a: 1\n", 0],
      [["-pyaml", "-oyaml", "."], "a: 1\n", "a: 1\n", 0],
      [["-e", ".missing", "/data.yaml"], "", "null\n", 1],
      [["."], "a: 1\n---\na: 2\n", "a: 1\n---\na: 2\n", 0],
      [[".a += 1"], "---\na: 1\n---\na: 2\n", "---\na: 2\n---\na: 3\n", 0],
      [["--no-doc", "."], "---\na: 1\n---\na: 2\n", "a: 1\na: 2\n", 0],
      [["eval-all", ".a"], "a: 1\n---\na: 2\n", "1\n---\n2\n", 0],
      [["ea", ".a"], "a: 1\n---\na: 2\n", "1\n---\n2\n", 0],
      [["-P", "-I", "4", "."], '{"a":{"b":1}}', "a:\n    b: 1\n", 0],
    ] as const) {
      const stdout: string[] = [], stderr: string[] = [];
      const carrier = createCommandArguments([...args]);
      const result = await factory().execute({ command: "yq", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: {}, fs: fs, signal: new AbortController().signal, stdin: toByteSource(encoder.encode(input)),
        stdout: { async write(bytes) { stdout.push(decoder.decode(bytes)); } },
        stderr: { async write(bytes) { stderr.push(decoder.decode(bytes)); } },
      });
      assert.equal(result.exitCode, status, stderr.join(""));
      assert.equal(stdout.join(""), expected);
      if (status === 0) assert.equal(stderr.join(""), "");
    }
  });
}
