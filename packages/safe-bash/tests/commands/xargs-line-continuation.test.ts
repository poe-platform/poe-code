import assert from "node:assert/strict";
import test from "node:test";
import { executionCommands } from "../../src/commands/execution.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const fixture of [
  { options: ["-L1"], input: "a \n\nb\nc\n", expected: [["a", "b"], ["c"]] },
  { options: ["-L2"], input: "a \n\nb\nc\n", expected: [["a", "b", "c"]] },
  { options: ["-L1"], input: "a\t\n\nb\nc\n", expected: [["a", "b"], ["c"]] },
  { options: ["-L2"], input: "a\t\n\nb\nc\n", expected: [["a", "b", "c"]] },
  { options: ["-L1"], input: "\n\na \n\n\nb\nc", expected: [["a", "b"], ["c"]] },
  { options: ["-L2"], input: "\n\na \n\n\nb\nc", expected: [["a", "b", "c"]] },
  { options: ["-L1"], input: "a\t\n\n\nb\nc", expected: [["a", "b"], ["c"]] },
  { options: ["-L2"], input: "a\t\n\n\nb\nc", expected: [["a", "b", "c"]] },
  { options: ["-L1"], input: "a \nb\nc\n", expected: [["a", "b"], ["c"]] },
  { options: ["-L2"], input: "a \nb\nc\n", expected: [["a", "b", "c"]] },
  { options: ["-L1"], input: "a\n\nb\nc\n", expected: [["a"], ["b"], ["c"]] },
  { options: ["-L2"], input: "a\n\nb\nc\n", expected: [["a", "b"], ["c"]] },
  { options: ["-L1"], input: "'a '\n\nb\nc\n", expected: [["a "], ["b"], ["c"]] },
  { options: ["-L2"], input: "'a '\n\nb\nc\n", expected: [["a ", "b"], ["c"]] },
  { options: ["-L1"], input: "a \n \t\nb\nc\n", expected: [["a", "b"], ["c"]] },
  { options: ["-L2"], input: "a \n \t\nb\nc\n", expected: [["a", "b", "c"]] },
  { options: ["-L1"], input: "", expected: [[]] },
  { options: ["-L2", "-r"], input: "\n \t\n\n", expected: [] },
  { options: ["-L1", "-n1"], input: "a \n\nb\nc\n", expected: [["a"], ["b"], ["c"]] },
  { options: ["-n1", "-L1"], input: "a \n\nb\nc\n", expected: [["a", "b"], ["c"]] },
  { options: ["-L1", "-I{}"], input: "a \n\nb\nc\n", expected: [["a "], ["b"], ["c"]], args: ["{}"] },
  { options: ["-I{}", "-L1"], input: "a \n\nb\nc\n", expected: [["a", "b"], ["c"]] },
  { options: ["-L1", "-EEND"], input: "a \n\nEND\nb\n", expected: [["a"]] },
  { options: ["-L2", "-EEND"], input: "a \n\nb\nc\nEND\nd\n", expected: [["a", "b", "c"]] },
]) for (const chunkSize of [Infinity, 1, 3]) {
  test(`xargs logical line grouping ${JSON.stringify(fixture)}, chunk size ${chunkSize}`, async () => {
    const captured: string[][] = [];
    const output: Uint8Array[] = [];
    const errors: Uint8Array[] = [];
    const bytes = new TextEncoder().encode(fixture.input);
    const stdin = (async function* () {
      if (chunkSize === Infinity) { yield bytes; return; }
      const buffer = new Uint8Array(chunkSize);
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const chunk = bytes.subarray(offset, offset + chunkSize);
        buffer.set(chunk);
        yield buffer.subarray(0, chunk.length);
        yield new Uint8Array();
      }
    })();
    const command = executionCommands(context => {
      assert.equal(context.command, "capture");
      captured.push([...context.args]);
      return { exitCode: 0 };
    }).find(command => command.name === "xargs")!;
    const result = await command.execute({
      command: "xargs", args: [...fixture.options, "capture", ...(fixture.args ?? [])],
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, stdin,
      stdout: { async write(chunk) { output.push(chunk.slice()); } },
      stderr: { async write(chunk) { errors.push(chunk.slice()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), "");
    assert.equal(Buffer.concat(errors).toString(), "");
    assert.deepEqual(captured, fixture.expected);
  });
}
