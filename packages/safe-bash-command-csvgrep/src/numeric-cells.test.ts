import assert from "node:assert/strict";
import test from "node:test";
import { csvgrep, type CsvgrepOptions } from "./index.js";
import { nativeSource } from "./test-filesystem.js";

// csvkit 2.2.0 FilteringCSVReader passes reader values directly to predicates:
// substring/regex require strings; a float is never a member of a string set.
// QUOTE_NONNUMERIC (2) and QUOTE_STRINGS (4) convert only unquoted numbers.
for (const quoting of [2, 4] as const) {
  const cases: readonly {
    name: string; args: string[]; options: CsvgrepOptions; input: string;
    output: string; error?: string;
  }[] = [
    { name: "substring rejects a float after writing earlier rows", args: ["-m123"], options: { match: "123" },
      input: '"n"\n"123"\n123\n"123"\n', output: "n\n123\n",
      error: "TypeError: argument of type 'float' is not iterable\n" },
    { name: "sequence regex rejects a float", args: ["-r123"], options: { regex: "123" },
      input: '"n"\n123\n', output: "n\n", error: "TypeError: expected string or bytes-like object\n" },
    { name: "compiled regex rejects a float", args: ["-r(123)+"], options: { regex: "(123)+" },
      input: '"n"\n123\n', output: "n\n", error: "TypeError: expected string or bytes-like object\n" },
    { name: "file membership distinguishes numbers from strings", args: ["-fF"], options: { file: "F" },
      input: '"n"\n123\n"123.0"\n"123"\n', output: "n\n123.0\n" },
    { name: "inverted file membership retains floats until output", args: ["-fF", "-i"], options: { file: "F", invert: true },
      input: '"n"\n123\n"123.0"\n"123"\n', output: "n\n123.0\n123\n" },
    { name: "numeric headers are formatted for column selection", args: ["-m123"], options: { match: "123" },
      input: '123\n"123"\n', output: "123.0\n123\n" },
    { name: "quoted numbers remain searchable", args: ["-m123"], options: { match: "123" },
      input: '"n"\n"123"\n"456"\n', output: "n\n123\n" },
    { name: "empty pattern skips numeric predicates", args: ["-m", ""], options: { match: "" },
      input: '"n"\n123\n', output: "n\n123.0\n" },
    { name: "any-match stops before a numeric cell", args: ["-c1,2", "-a", "-m123"],
      options: { columns: "1,2", any: true, match: "123" },
      input: '"n","v"\n"123",123\n', output: "n,v\n123,123.0\n" },
    { name: "all-match stops before a numeric cell", args: ["-c1,2", "-m123"],
      options: { columns: "1,2", match: "123" },
      input: '"n","v"\n"456",123\n', output: "n,v\n" },
    { name: "headerless input retains numeric cells", args: ["-H", "-m123"], options: { headerless: true, match: "123" },
      input: '123\n', output: "a\n", error: "TypeError: argument of type 'float' is not iterable\n" }
  ];
  for (const c of cases) test(`quoting ${quoting}: ${c.name}`, async () => {
    for (const sdk of [false, true]) {
      let output = "", error = "", closed = 0, reads = 0;
      const encoder = new TextEncoder(), decoder = new TextDecoder();
      const fs = await nativeSource(["/vfs/F"], () => {
        reads++;
        return (async function* () { yield encoder.encode("123.0\n"); })();
      });
      const result = await csvgrep({
        command: "csvgrep", args: ["-c1", `-u${quoting}`, ...c.args],
        stdin: (async function* () {
          try { yield encoder.encode(c.input); } finally { closed++; }
        })(),
        stdout: { async write(bytes) { output += decoder.decode(bytes); } },
        stderr: { async write(bytes) { error += decoder.decode(bytes); } },
        cwd: "/vfs", env: {}, signal: new AbortController().signal, fs
      }, sdk ? { columns: "1", dialect: { quoting }, ...c.options } : undefined);
      assert.equal(result.exitCode, c.error ? 1 : 0, error);
      assert.equal(output, c.output);
      assert.equal(error, c.error ?? "");
      assert.equal(closed, 1);
      assert.equal(reads, c.options.file ? 1 : 0);
      assert.equal(result.accounting.retainedBytes, 0);
    }
  });
}
