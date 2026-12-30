import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

// Recorded Mike yq 4.53.3/4.54.3 consensus, also verified with 4.55.1.
// Input bytes, evaluation mode, operands, expression, stdout. No native tool in CI.
const cases: [string, string, string[], string, string][] = [
  ["", "eval", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"\",0,0]\n"],
  ["", "eval", ["-"], "[filename,fileIndex,documentIndex]", "[\"\",0,0]\n"],
  ["", "eval-all", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"\",0,0]\n"],
  ["", "eval-all", ["-"], "[filename,fileIndex,documentIndex]", "[\"\",0,0]\n"],
  [" \n", "eval", ["a.yml"], "filename", "\"a.yml\"\n"],
  [" \n", "eval", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  [" \n", "eval", ["a.yml"], ". as $x | $x | filename", "\"a.yml\"\n"],
  [" \n", "eval", ["-"], "filename", "\"-\"\n"],
  [" \n", "eval", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  [" \n", "eval", ["-"], ". as $x | $x | filename", "\"-\"\n"],
  [" \n", "eval", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n[\"a.yml\",1,0]\n"],
  [" \n", "eval", ["first.yml", "a.yml"], ". as $x | $x | filename", "\"first.yml\"\n\"a.yml\"\n"],
  [" \n", "eval-all", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  [" \n", "eval-all", ["a.yml"], ". as $x | $x | filename", "\"a.yml\"\n"],
  [" \n", "eval-all", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  [" \n", "eval-all", ["-"], ". as $x | $x | filename", "\"-\"\n"],
  [" \n", "eval-all", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n"],
  [" \n", "eval-all", ["first.yml", "a.yml"], ". as $x | $x | filename", "\"first.yml\"\n"],
  ["\n", "eval", ["a.yml"], "filename", "\"a.yml\"\n"],
  ["\n", "eval", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["\n", "eval", ["a.yml"], ". as $x | $x | filename", "\"a.yml\"\n"],
  ["\n", "eval", ["-"], "filename", "\"-\"\n"],
  ["\n", "eval", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["\n", "eval", ["-"], ". as $x | $x | filename", "\"-\"\n"],
  ["\n", "eval", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n[\"a.yml\",1,0]\n"],
  ["\n", "eval", ["first.yml", "a.yml"], ". as $x | $x | filename", "\"first.yml\"\n\"a.yml\"\n"],
  ["\n", "eval-all", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["\n", "eval-all", ["a.yml"], ". as $x | $x | filename", "\"a.yml\"\n"],
  ["\n", "eval-all", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["\n", "eval-all", ["-"], ". as $x | $x | filename", "\"-\"\n"],
  ["\n", "eval-all", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n"],
  ["\n", "eval-all", ["first.yml", "a.yml"], ". as $x | $x | filename", "\"first.yml\"\n"],
  ["# heading\n", "eval", ["a.yml"], "filename", "\"a.yml\"\n"],
  ["# heading\n", "eval", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["# heading\n", "eval", ["a.yml"], ". as $x | $x | filename", "\"a.yml\"\n"],
  ["# heading\n", "eval", ["-"], "filename", "\"-\"\n"],
  ["# heading\n", "eval", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["# heading\n", "eval", ["-"], ". as $x | $x | filename", "\"-\"\n"],
  ["# heading\n", "eval", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n[\"a.yml\",1,0]\n"],
  ["# heading\n", "eval", ["first.yml", "a.yml"], ". as $x | $x | filename", "\"first.yml\"\n\"a.yml\"\n"],
  ["# heading\n", "eval-all", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["# heading\n", "eval-all", ["a.yml"], ". as $x | $x | filename", "\"a.yml\"\n"],
  ["# heading\n", "eval-all", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["# heading\n", "eval-all", ["-"], ". as $x | $x | filename", "\"-\"\n"],
  ["# heading\n", "eval-all", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n"],
  ["# heading\n", "eval-all", ["first.yml", "a.yml"], ". as $x | $x | filename", "\"first.yml\"\n"],
  ["---\n", "eval", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["---\n", "eval", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["---\n", "eval", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n[\"a.yml\",1,0]\n"],
  ["---\n", "eval-all", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["---\n", "eval-all", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["---\n", "eval-all", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0,\"a.yml\",1,0]\n"],
  ["null\n", "eval", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["null\n", "eval", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["null\n", "eval", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n[\"a.yml\",1,0]\n"],
  ["null\n", "eval-all", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["null\n", "eval-all", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["null\n", "eval-all", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0,\"a.yml\",1,0]\n"],
  ["{}\n", "eval", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["{}\n", "eval", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["{}\n", "eval", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n[\"a.yml\",1,0]\n"],
  ["{}\n", "eval-all", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["{}\n", "eval-all", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["{}\n", "eval-all", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0,\"a.yml\",1,0]\n"],
  ["v: 3\n", "eval", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["v: 3\n", "eval", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["v: 3\n", "eval", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0]\n[\"a.yml\",1,0]\n"],
  ["v: 3\n", "eval-all", ["a.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0]\n"],
  ["v: 3\n", "eval-all", ["-"], "[filename,fileIndex,documentIndex]", "[\"-\",0,0]\n"],
  ["v: 3\n", "eval-all", ["first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0,\"a.yml\",1,0]\n"],
  // Additional native 4.54.3 controls for header preprocessing and operand order.
  [" \n", "eval-all", ["--header-preprocess=false", "first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0,\"a.yml\",1,0]\n"],
  [" \n", "eval-all", ["a.yml", "first.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0,\"first.yml\",1,0]\n"],
  [" \n", "eval-all", ["empty.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"\",0,0]\n"],
  ["\n", "eval-all", ["--header-preprocess=false", "first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0,\"a.yml\",1,0]\n"],
  ["\n", "eval-all", ["a.yml", "first.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0,\"first.yml\",1,0]\n"],
  ["\n", "eval-all", ["empty.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"\",0,0]\n"],
  ["# heading\n", "eval-all", ["--header-preprocess=false", "first.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"first.yml\",0,0,\"a.yml\",1,0]\n"],
  ["# heading\n", "eval-all", ["a.yml", "first.yml"], "[filename,fileIndex,documentIndex]", "[\"a.yml\",0,0,\"first.yml\",1,0]\n"],
  ["# heading\n", "eval-all", ["empty.yml", "a.yml"], "[filename,fileIndex,documentIndex]", "[\"\",0,0]\n"],
];

for (const [input, mode, operands, expression, expected] of cases) {
  test(`yq filename: ${JSON.stringify(input)} ${mode} ${operands.join(" ")} ${expression}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const files = {"a.yml": input, "first.yml": "v: 9\n", "empty.yml": ""};
    let stdout = "", stderr = "", live = 0;
    try {
      for (const [path, content] of Object.entries(files)) {
        await writeFuseFile(fs, `/${path}`, new TextEncoder().encode(content));
      }
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments([mode, "-o=json", "-I=0", expression, ...operands]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(operands[0] === "-" ? input : ""),
        memoryBudget: {reserve(bytes) {live += bytes; return () => {live -= bytes;};}},
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual({stdout, stderr, exitCode: result.exitCode}, {stdout: expected, stderr: "", exitCode: 0});
      for (const [path, content] of Object.entries(files)) {
        assert.deepEqual(await readFuseFile(fs, `/${path}`), new TextEncoder().encode(content));
      }
      assert.equal(live, 0);
    } finally {await fs.destroy();}
  });
}
