import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "@poe-code/safe-fs/runtime-core";
import { createPagerCommand, evalSyncLess } from "./index.js";

for (const name of ["less", "more"] as const) {
  for (const flags of [[], ["-s"]]) {
    for (const files of [["-", "-"], ["/file", "-", "/file", "-", "/file"]]) {
      test(`${name} consumes reusable stdin once: ${[...flags, ...files].join(" ")}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = new TextEncoder().encode("a\n");
        const fileBytes = new TextEncoder().encode("b\n");
        await writeFuseFile(fs, "/file", fileBytes);
        const stdin = toByteSource(input);
        const iterations = t.mock.method(stdin, Symbol.asyncIterator);
        const charges: number[] = [];
        const namedFiles = files.filter(file => file !== "-");
        const fileCount = name === "less" ? new Set(namedFiles).size : namedFiles.length;
        let stdout = "";
        let stderr = "";
        const result = await createPagerCommand(name, {
          maxInputBytes: input.length + fileCount * fileBytes.length,
        }).execute({
          command: name, args: [...flags, ...files], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin,
          inputBudget: { maxBytes: Infinity, check(bytes) { charges.push(bytes); } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        const lessBodies = files.length === 2 ? ["a\n"] : ["b\n", "a\n"];
        const bodies = name === "less" ? lessBodies
          : files.length === 2 ? ["a\n", ""] : ["b\n", "a\n", "b\n", "", "b\n"];
        const expected = bodies.map((body, index) => name === "more"
          ? `::::::::::::::\n${files[index]}\n::::::::::::::\n${body}` : body).join("");
        assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
        assert.equal(iterations.mock.callCount(), 1);
        assert.deepEqual(charges, files.length === 2 ? [2] : name === "less" ? [2, 4] : [2, 4, 6, 8]);
        assert.equal(evalSyncLess(input, [...flags, ...files], () => fileBytes), lessBodies.join(""));
      });
    }
  }

  test(`${name} closes stdin immediately when the output sink rejects`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reason = new Error("sink closed");
    let pulls = 0;
    let closed = false;
    await assert.rejects(async () => createPagerCommand(name).execute({
      command: name, args: ["-", "-"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        try {
          pulls++;
          yield* toByteSource("a\n");
          pulls++;
          yield* toByteSource("b\n");
        } finally { closed = true; }
      })(),
      stdout: { async write() { throw reason; } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    }), error => error === reason);
    assert.equal(pulls, 1);
    assert.equal(closed, true);
  });
}
