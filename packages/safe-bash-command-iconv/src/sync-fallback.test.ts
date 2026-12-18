import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.js";
import { evalSyncIconv } from "./index.js";

for (const mode of ["-c", "//IGNORE"]) {
  for (const fixture of [
    { name: "invalid UTF-8 byte", from: "UTF-8", to: "UTF-8", input: "41ff42", output: "4142", diagnostic: "" },
    { name: "invalid ASCII byte", from: "ASCII", to: "UTF-8", input: "41ff42", output: "4142", diagnostic: "" },
    { name: "unrepresentable ASCII scalar", from: "UTF-8", to: "ASCII", input: "c3a9", output: "", diagnostic: "" },
    { name: "unrepresentable Latin-1 scalar", from: "UTF-8", to: "LATIN1", input: "e282ac", output: "", diagnostic: "" },
    { name: "incomplete UTF-8 tail", from: "UTF-8", to: "UTF-8", input: "41c3", output: "41", diagnostic: "iconv: incomplete character or shift sequence at end of buffer\n" },
  ]) {
    test(`sync iconv declines ${fixture.name} with ${mode} before writing`, async () => {
      const args = ["-f", fixture.from, "-t", fixture.to + (mode === "//IGNORE" ? mode : ""), ...(mode === "-c" ? [mode] : [])];
      const input = Buffer.from(fixture.input, "hex");
      const result = await run(args, input);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdoutHex, fixture.output);
      assert.equal(Buffer.from(result.stderrHex, "hex").toString(), fixture.diagnostic);

      let writes = 0;
      const redirected = evalSyncIconv(input, [...args, "-o", "output"], undefined, () => { writes++; return true; });
      assert.equal(writes, 0);
      assert.equal(redirected, undefined);
      assert.equal(evalSyncIconv(input, args), undefined);
    });
  }

  test(`sync iconv handles valid ASCII with ${mode}`, async () => {
    const args = ["-f", "UTF-8", "-t", "ASCII" + (mode === "//IGNORE" ? mode : ""), ...(mode === "-c" ? [mode] : [])];
    const input = new TextEncoder().encode("valid ASCII\n");
    assert.deepEqual(evalSyncIconv(input, args), input);
    assert.deepEqual(await run(args, input), { exitCode: 0, stdoutHex: Buffer.from(input).toString("hex"), stderrHex: "" });
    let writes = 0;
    assert.deepEqual(evalSyncIconv(input, [...args, "-o", "output"], undefined, (path, bytes) => {
      writes++;
      assert.equal(path, "output");
      assert.deepEqual(bytes, input);
      return true;
    }), new Uint8Array());
    assert.equal(writes, 1);
  });
}

test("sync iconv retains its 16384-byte input cap before writing", () => {
  const args = ["-c", "-f", "UTF-8", "-t", "ASCII"];
  const input = new Uint8Array(16384).fill(65);
  assert.deepEqual(evalSyncIconv(input, args), input);
  let writes = 0;
  assert.equal(evalSyncIconv(new Uint8Array(16385).fill(65), [...args, "-o", "output"], undefined, () => {
    writes++;
    return true;
  }), undefined);
  assert.equal(writes, 0);
});
