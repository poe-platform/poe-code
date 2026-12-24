import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";
import cases from "./more-banner-cases.json" with { type: "json" };

// Plain output recorded from util-linux more 2.39.3 with captured stdout;
// selection and numbering follow the virtual pager's documented profile.
for (const { args, stdout } of cases) {
  test(`more captured output: ${args.join(" ") || "stdin"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [file, input] of Object.entries({ "data.txt": "alpha\nbeta\n", "second.txt": "gamma\n", "empty.txt": "" })) {
      await writeFuseFile(fs, `/${file}`, Buffer.from(input));
    }
    const output: Uint8Array[] = [];
    const result = await createPagerCommand("more").execute({
      command: "more", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource("alpha\nbeta\n"),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), stdout);
  });
}
