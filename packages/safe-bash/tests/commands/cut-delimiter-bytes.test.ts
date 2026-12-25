import assert from "node:assert/strict";
import test from "node:test";
import { textCommands } from "../../src/commands/text.js";
import { createCommandArguments, shellValueFromBytes, toByteSource, type ShellValue } from "../../src/contracts/index.js";
import { chunks, fixture } from "./helpers.js";

const cut = textCommands().find(command => command.name === "cut")!;
const raw = (hex: string, prefix = "") => shellValueFromBytes(Buffer.concat([Buffer.from(prefix), Buffer.from(hex, "hex")]));
const cases: { name: string; args: ShellValue[]; input: string; output: string; locale?: string }[] = [];

// Recorded GNU byte expectations; no native subprocess is needed in CI.
for (const delimiter of ["ff", "fe"]) {
  for (const option of ["-d", "-dattached", "-sd", "--delimiter", "--delimiter=", "--del", "--del="]) {
    const args = option.endsWith("=") || option === "-dattached" || option === "-sd"
      ? [raw(delimiter, option === "-dattached" ? "-d" : option)] : [option, raw(delimiter)];
    cases.push({ name: `${option} ${delimiter}`, args: [...args, "-f2"], input: `61${delimiter}62${delimiter}630a`, output: "620a" });
  }
}
cases.push(
  { name: "only delimited", args: ["-s", "-d", raw("ff"), "-f2"], input: "780a61ff620a", output: "620a" },
  { name: "default raw field joiner", args: [raw("fe", "-d"), "-f1,3"], input: "61fe62fe630a", output: "61fe630a" },
  { name: "field complement and NUL records", args: ["-z", "--complement", "-f2", raw("ff", "--del=")], input: "61ff62ff630078ff79ff7a", output: "61ff630078ff7a00" },
  { name: "byte output separate", args: ["-b1,3", "--output-delimiter", raw("ff")], input: "61626364650a", output: "61ff630a" },
  { name: "byte output attached", args: ["-b1,3", raw("feff", "--output-delimiter=")], input: "6162630a", output: "61feff630a" },
  { name: "character output abbreviated separate", args: ["-c1,3", "--out", raw("feff")], input: "6162630a", output: "61feff630a" },
  { name: "character output abbreviated attached", args: ["-c1,3", raw("ff", "--out=")], input: "6162630a", output: "61ff630a" },
  { name: "Unicode character output", args: ["-c1,3", raw("feff", "--out=")], input: "c3a978f09f98800a", output: "c3a9fefff09f98800a", locale: "C.UTF-8" },
  { name: "field output", args: ["-d:", "-f1,3", raw("feff", "--out=")], input: "613a623a630a", output: "61feff630a" },
  { name: "byte complement output", args: ["--complement", "-b2", "--out", raw("ff")], input: "6162630a", output: "61ff630a" },
  { name: "adjacent ranges", args: ["-b1,2,3-4", raw("ff", "--out=")], input: "61626364650a", output: "61ff62ff63640a" },
  { name: "last delimiter wins", args: [raw("ff", "--del="), "-d", raw("fe"), "-f1,3", "--out=unused", "--out", raw("ff")], input: "61fe62fe630a", output: "61ff630a" },
  { name: "ASCII", args: ["--del=:", "-f1,3", "--out=|"], input: "613a623a630a", output: "617c630a" },
  { name: "empty input delimiter", args: ["--del=", "-f1,3"], input: "61006200630a", output: "6100630a" },
  { name: "empty output delimiter", args: ["-b1,3", "--out="], input: "6162630a", output: "6100630a" },
  { name: "UTF-8 output", args: ["-b1,3", "--out=é😀"], input: "6162630a", output: "61c3a9f09f9880630a" },
  { name: "literal replacement character", args: ["-d�", "-f2"], input: "61efbfbd620a", output: "620a" },
  // Safe Bash maintains Unicode input separators as an extension to GNU cut.
  { name: "Unicode input separator", args: ["--del=😀", "-f1,3"], input: "61f09f988062f09f9880630a", output: "61f09f9880630a" },
);

for (const specimen of cases) for (const source of ["whole", "fragmented", "reused"] as const) {
  test(`cut delimiter bytes: ${specimen.name}, ${source}`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy?.());
    const input = Buffer.from(specimen.input, "hex");
    const reused = { async *[Symbol.asyncIterator]() {
      const buffer = new Uint8Array(2);
      for (let offset = 0; offset < input.length; offset += buffer.length) {
        const part = input.subarray(offset, offset + buffer.length);
        buffer.set(part);
        yield buffer.subarray(0, part.length);
      }
      buffer.fill(0);
    } };
    const argumentValues = createCommandArguments(specimen.args);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await cut.execute({
      command: "cut", args: argumentValues.args, argumentValues, fs, cwd: "/work",
      env: { LC_ALL: specimen.locale ?? "C" }, signal: new AbortController().signal,
      stdin: source === "whole" ? toByteSource(input) : source === "fragmented" ? chunks(input, 1) : reused,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).length, 0);
    assert.equal(Buffer.concat(stdout).toString("hex"), specimen.output);
  });
}

