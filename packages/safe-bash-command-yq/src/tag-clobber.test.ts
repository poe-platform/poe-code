import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

async function run(args: string[], input: string, fs: ReturnType<typeof createMemoryFuseFileSystem>) {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Mike Farah yq's assign-update custom-types-clobber behavior: =c adopts
// the replacement tag, while ordinary assignment retains the target tag.
for (const [replacement, tag] of [
  ["!dog woof", "!dog"],
  ["!<tag:example.com,2026:dog> woof", "tag:example.com,2026:dog"],
  ["!!str woof", "!!str"],
  ["!!bool false", "!!bool"],
  ["false", "!!bool"],
  ["woof", "!!str"],
] as const) {
  for (const [location, input, assignment, selection, stdout] of [
    ["map", `a: !cat meow\nb: ${replacement}\n`, ".a =c .b", ".a", `a: ${replacement}\nb: ${replacement}\n`],
    ["sequence", `- !cat meow\n- ${replacement}\n`, ".[0] =c .[1]", ".[0]", `- ${replacement}\n- ${replacement}\n`],
    ["root", `a: !cat meow\nb: ${replacement}\n`, ". =c .b", ".", `${replacement.endsWith("false") ? "false" : "woof"}\n`],
  ] as const) test(`yq tag clobber preserves ${replacement} at ${location}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      assert.deepEqual(await run([assignment], input, fs), { exitCode: 0, stdout, stderr: "" });
      assert.deepEqual(await run([`${assignment} | ${selection} | tag`], input, fs), {
        exitCode: 0, stdout: `${tag}\n`, stderr: "",
      });
    } finally {
      await fs.destroy();
    }
  });
}

test("yq normal assignment retains the target's custom tag", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = "a: !cat meow\nb: !dog woof\n";
    assert.deepEqual(await run([".a = .b"], input, fs), {
      exitCode: 0, stdout: "a: !cat woof\nb: !dog woof\n", stderr: "",
    });
    assert.deepEqual(await run([".a = .b | .a | tag"], input, fs), {
      exitCode: 0, stdout: "!cat\n", stderr: "",
    });
  } finally {
    await fs.destroy();
  }
});

for (const [replacement, tag] of [
  ["!dog woof", "!dog"],
  ["!<tag:example.com,2026:dog> woof", "tag:example.com,2026:dog"],
] as const) test(`yq in-place tag clobber survives reparsing ${tag}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/config.yml", new TextEncoder().encode(`a: !cat meow\nb: ${replacement}\n`));
    assert.deepEqual(await run(["-i", ".a =c .b", "/config.yml"], "", fs), {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/config.yml")), `a: ${replacement}\nb: ${replacement}\n`);
    assert.deepEqual(await run([".a | tag", "/config.yml"], "", fs), {
      exitCode: 0, stdout: `${tag}\n`, stderr: "",
    });
  } finally {
    await fs.destroy();
  }
});
