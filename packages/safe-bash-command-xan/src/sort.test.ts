import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createXanCommand } from "./index.js";

async function run(args: string[], input: string) {
  const argumentValues = createCommandArguments(args);
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createXanCommand().execute({
      command: "xan", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
      stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test("numeric sort preserves adjacent integer keys above 2^53", async () => {
  assert.deepEqual(await run(["sort", "-N", "-s", "n"], "k,n\na,9007199254740993\nb,9007199254740992\na,3\n"), {
    exitCode: 0, stdout: "k,n\na,3\nb,9007199254740992\na,9007199254740993\n", stderr: "",
  });
});

// Recorded Xan integer ordering, including signed 64-bit endpoints.
const ordered = [
  "min,-9223372036854775808", "min-next,-9223372036854775807",
  "negative-lower,-9007199254740993", "negative-higher,-9007199254740992",
  "fraction,-1.5", "zero,-0", "exponent,2e0", "fraction-positive,2.5",
  "lower,9007199254740992", "higher-first,+09007199254740993",
  "higher-second,9007199254740993", "max-previous,9223372036854775806", "max,9223372036854775807",
];
for (const reverse of [false, true]) test(`numeric sort retains exact cells and stable ties, reverse=${reverse}`, async () => {
  const rows = reverse ? ordered : [12, 9, 10, 8, 11, 1, 3, 0, 2, 7, 6, 5, 4].map(index => ordered[index]);
  const input = "id,n\n" + rows.join("\n").replace("+09007199254740993", '"+09007199254740993"') + "\n";
  const expected = reverse ? [...ordered.slice(11)].reverse().concat(ordered.slice(9, 11), ordered[8]!, [...ordered.slice(0, 8)].reverse()) : ordered;
  assert.deepEqual(await run(["sort", "-N", "-s", "n", ...(reverse ? ["-R"] : [])], input), {
    exitCode: 0, stdout: "id,n\n" + expected.join("\n") + "\n", stderr: "",
  });
});

test("numeric sort only deduplicates equal keys and honors secondary keys", async () => {
  assert.deepEqual(await run(["sort", "-N", "-u", "-s", "n"], "id,n\nfirst,9007199254740993\nsecond,9007199254740992\nthird,+09007199254740993\n"), {
    exitCode: 0, stdout: "id,n\nsecond,9007199254740992\nfirst,9007199254740993\n", stderr: "",
  });
  assert.deepEqual(await run(["sort", "-N", "-s", "n,m"], "n,m\n9007199254740993,1\n9007199254740992,2\n9007199254740992,1\n"), {
    exitCode: 0, stdout: "n,m\n9007199254740992,1\n9007199254740992,2\n9007199254740993,1\n", stderr: "",
  });
});

test("top shares exact numeric ordering", async () => {
  assert.deepEqual(await run(["top", "-l", "1", "n"], "n\n9007199254740992\n9007199254740993\n"), {
    exitCode: 0, stdout: "n\n9007199254740993\n", stderr: "",
  });
});
