import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { htmlqBytes } from "./behavior.js";
import { htmlq } from "./command.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const limitError = { code: "E_LIMIT", resource: "outputBytes" };

for (const implementation of ["source", "command"] as const) {
  for (const flags of [["-t"], ["-a", "a"], []]) {
    test(`${implementation} ${flags.join(" ") || "markup"} admits output before encoding`, async t => {
      const encode = TextEncoder.prototype.encode;
      const encoded: string[] = [];
      t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, value?: string) {
        // Stored parsing also encodes tokens; observe only projection allocations.
        const caller = new Error().stack?.split("\n").find(line => line.includes("/src/") && !line.includes("/output-admission.test.ts:")) ?? "";
        if (["/behavior.ts:", "/stored-project.ts:", "/serializer.ts:"].some(file => caller.includes(file)))
          encoded.push(value ?? "");
        return encode.call(this, value);
      });
      const run = async (value: string, outputBytes: number) => {
        const bytes = encoder.encode(`<p a="${value}">${value}</p>`);
        encoded.length = 0;
        const source = (async function* () { yield bytes; })();
        const signal = new AbortController().signal;
        let output = "", error: unknown;
        if (implementation === "source") {
          try {
            for await (const chunk of htmlqBytes(source, ["p", ...flags], { signal, limits: { outputBytes } }))
              output += decoder.decode(chunk);
          } catch (caught) { error = caught; }
        } else {
          const fs = createMemoryFuseFileSystem();
          const result = await htmlq({
            command: "htmlq", args: [], fs, cwd: "/", env: {}, signal, stdin: source,
            stdout: { async write(chunk: Uint8Array) { output += decoder.decode(chunk); } },
            stderr: { async write() {} }
          } as unknown as CommandContext, { argv: ["p", ...flags], limits: { outputBytes } });
          error = result.error;
          assert.equal(result.exitCode, error ? 1 : 0);
          assert.deepEqual(await readFuseDirectory(fs, "/"), []);
        }
        return { output, error };
      };
      const zero = await run("A", 0);
      assert.throws(() => { throw zero.error; }, limitError);
      assert.equal(zero.output, "");
      assert.ok(!encoded.some(value => value.includes("A")), `rejected projection was encoded: ${JSON.stringify(encoded)}`);
      if (!flags.length) return;
      for (const value of ["A", "é", "€", "😀", "Aé€😀", "x".repeat(2047) + "😀Z"]) {
        const size = encoder.encode(value).length;
        const exact = await run(value, size + 1);
        assert.equal(exact.error, undefined);
        assert.equal(exact.output, value + "\n");
        assert.equal(encoded.join(""), value + "\n");
        assert.ok(encoded.every(chunk => chunk.length <= 2048));
        const newline = await run(value, size);
        assert.throws(() => { throw newline.error; }, limitError);
        assert.equal(newline.output, value);
        assert.ok(!encoded.includes("\n"), "rejected newline was encoded");
      }
      const prefix = "x".repeat(2048);
      const later = await run(prefix + "é", 2048);
      assert.throws(() => { throw later.error; }, limitError);
      assert.equal(later.output, prefix);
      assert.ok(!encoded.includes("é"), "rejected suffix was encoded");
    });
  }
}

for (const flags of [["-t"], ["-a", "a"]]) {
  test(`command ${flags.join(" ")} preserves staged destination on output rejection`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/result", encoder.encode("old"));
    const result = await htmlq({
      command: "htmlq", args: [], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () { yield encoder.encode('<p a="é">é</p>'); })(),
      stdout: { async write() { assert.fail("Unexpected stdout"); } },
      stderr: { async write() {} }
    } as unknown as CommandContext, { argv: ["p", ...flags, "-o", "result"], limits: { outputBytes: 2 } });
    assert.equal(result.exitCode, 1);
    assert.throws(() => { throw result.error; }, limitError);
    assert.equal(decoder.decode(await readFuseFile(fs, "/result")), "old");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)), ["result"]);
  });
}
