import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

const source = '<svg><path d="M2 4L3 4"/><path d="M4 5L6 5"/></svg>';

// Recorded SVGO 4.0.0 output with the default preset and floatPrecision 3.
for (const [args, expected] of [
  [[], '<svg><path d="M2 4h1M4 5h2"/></svg>'],
  [["--pretty"], '<svg>\n    <path d="M2 4h1M4 5h2"/>\n</svg>\n'],
  [["--pretty", "--indent", "2"], '<svg>\n  <path d="M2 4h1M4 5h2"/>\n</svg>\n'],
  [["--multipass", "--pretty", "--indent", "2"], '<svg>\n  <path d="M2 4h1m1 1h2"/>\n</svg>\n']
] as const) {
  test(`published svgo preserves the requested optimization passes: ${args.join(" ") || "default"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "";
    try {
      assert.deepEqual(await createSvgoCommand().execute({
        command: "svgo", args: createCommandArguments(["-s", source, ...args]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      }), { exitCode: 0 });
      assert.equal(stdout, expected);
    } finally { await fs.destroy(); }
  });
}

test("published svgo pretty printing runs custom plugins only once without multipass", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode(`
      export default {
        plugins: ["preset-default", {name: "count-passes", fn() {console.error("optimizer pass");}}]
      };
    `));
    assert.deepEqual(await createSvgoCommand().execute({
      command: "svgo", args: createCommandArguments(["--pretty", "--indent", "2", "-s", source]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }), { exitCode: 0 });
    assert.equal(stdout, '<svg>\n  <path d="M2 4h1M4 5h2"/>\n</svg>\n');
    assert.equal(stderr, "optimizer pass\n");
  } finally { await fs.destroy(); }
});
