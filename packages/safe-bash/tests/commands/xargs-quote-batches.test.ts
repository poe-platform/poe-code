import assert from "node:assert/strict";
import test from "node:test";
import { executionCommands } from "../../src/commands/execution.js";
import { run } from "./helpers.js";

for (const fixture of [
  { options: [], input: "a QUOTEbad", expected: [["a"]] },
  { options: ["-n4"], input: "a QUOTEbad", expected: [["a"]] },
  { options: ["-L1"], input: "a QUOTEbad", expected: [] },
  { options: ["-L1"], input: "a b\nc QUOTEbad", expected: [["a", "b"]] },
  { options: ["-L2"], input: "a b\nc QUOTEbad", expected: [] },
  { options: ["-L1"], input: "a \n\nb QUOTEbad", expected: [] },
  { options: ["-L", "1"], input: "a QUOTEbad\nignored", expected: [] },
  { options: ["--max-lines=1"], input: "a QUOTEbad", expected: [] },
  { options: ["--max-lines"], input: "a QUOTEbad", expected: [] },
  { options: ["-l"], input: "a QUOTEbad", expected: [] },
  { options: ["-l2"], input: "a\nb QUOTEbad", expected: [] },
  { options: ["-x"], input: "a QUOTEbad", expected: [] },
  { options: ["--exit"], input: "a QUOTEbad", expected: [] },
  { options: ["-x", "-n4"], input: "a b c d e QUOTEbad", expected: [["a", "b", "c", "d"]] },
  { options: ["-L1", "-n4"], input: "a QUOTEbad", expected: [["a"]] },
  { options: ["-n4", "-L1"], input: "a QUOTEbad", expected: [] },
  { options: ["-x", "-L1", "-n4"], input: "a QUOTEbad", expected: [] },
  { options: ["-L1"], input: "QUOTEbad", expected: [] },
  { options: ["-x"], input: "QUOTEbad", expected: [] },
  { options: ["-L2"], input: "a QUOTEvalidQUOTE", expected: [["a", "valid"]], valid: true },
  { options: ["-x", "-n4"], input: "a QUOTEvalidQUOTE", expected: [["a", "valid"]], valid: true },
]) for (const quote of ["'", '"']) for (const chunkSize of [Infinity, 3]) {
  test(`xargs quote batch ${JSON.stringify(fixture)}, quote ${quote}, chunk size ${chunkSize}`, async () => {
    const captured: string[][] = [];
    const bytes = new TextEncoder().encode(fixture.input.replaceAll("QUOTE", quote));
    const stdin = (async function* () {
      if (chunkSize === Infinity) { yield bytes; return; }
      const buffer = new Uint8Array(chunkSize);
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const chunk = bytes.subarray(offset, offset + chunkSize);
        buffer.set(chunk);
        yield buffer.subarray(0, chunk.length);
      }
    })();
    const result = await run("xargs", [...fixture.options, "capture"], {
      stdin,
      commands: executionCommands(context => {
        captured.push([...context.args]);
        return { exitCode: 0 };
      }),
    });
    assert.deepEqual(captured, fixture.expected);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, fixture.valid ? "" : "xargs: unmatched quote in input\n");
    assert.equal(result.exitCode, fixture.valid ? 0 : 1);
  });
}
