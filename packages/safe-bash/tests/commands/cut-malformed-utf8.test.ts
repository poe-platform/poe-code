import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { textCommands } from "../../src/commands/text.js";
import { standardCommands } from "../../src/commands/index.js";
import { Shell } from "../../src/shell/index.js";
import { chunks, fixture, run } from "./helpers.js";

// Recorded GNU cut outputs; valid multibyte indexing follows GNU 9.12.
const cases = [
  { name: "invalid leading byte", args: ["-c", "1"], input: "ff5a0a", output: "ff0a" },
  { name: "incomplete sequence positions", args: ["-c", "2"], input: "e282580a", output: "820a" },
  { name: "complement", args: ["-c", "1", "--complement"], input: "41ff420a", output: "ff420a" },
  { name: "output delimiter", args: ["-c", "1,3", "--output-delimiter=|"], input: "ff41fe0a", output: "ff7cfe0a" },
  { name: "overlong encoding", args: ["-c", "2-3"], input: "e080805a0a", output: "80800a" },
  { name: "surrogate encoding", args: ["-c", "2-3"], input: "eda0805a0a", output: "a0800a" },
  { name: "above Unicode range", args: ["-c", "2-4"], input: "f49080805a0a", output: "9080800a" },
  { name: "invalid continuation", args: ["-c", "1-3"], input: "f09f41c3a90a", output: "f09f410a" },
  { name: "valid neighbors", args: ["-c", "2-4"], input: "c3a9fff09f9982fe5a0a", output: "fff09f9982fe0a" },
  { name: "literal replacement character", args: ["-c", "2"], input: "ffefbfbdfe0a", output: "efbfbd0a" },
  { name: "NUL records", args: ["-z", "-c", "2"], input: "e28200c3a9ff", output: "8200ff00" },
  { name: "unterminated sequence", args: ["-c", "2"], input: "f09f99", output: "9f0a" },
  { name: "valid UTF-8 widths", args: ["-c", "2-4"], input: "41c3a9e282acf09f99825a0a", output: "c3a9e282acf09f99820a" },
  { name: "byte mode", args: ["-b", "2-3"], input: "c3a9ff0a", output: "a9ff0a" },
  { name: "C locale", args: ["-c", "2-3"], input: "c3a9ff0a", output: "a9ff0a", locale: "C" },
];

for (const specimen of cases) for (const source of ["stdin", "single-byte chunks", "file"] as const) {
  test(`cut UTF-8 bytes: ${specimen.name} from ${source}`, async t => {
    const input = Buffer.from(specimen.input, "hex");
    const fs = await fixture({ input });
    t.after(() => fs.destroy?.());
    const result = await run("cut", [...specimen.args, ...(source === "file" ? ["input"] : [])], {
      fs, commands: textCommands(), env: { LC_ALL: specimen.locale ?? "C.UTF-8" },
      ...(source === "file" ? {} : { stdin: source === "single-byte chunks" ? chunks(input, 1) : input }),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdoutBytes.toString("hex"), specimen.output);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/input")).toString("hex"), specimen.input);
    assert.equal(input.toString("hex"), specimen.input);
  });
}

for (const tail of ["e28258", "c3a9ff", "f09f9982ff"]) {
  test(`cut UTF-8 bytes: positions cross the 4096-byte work boundary (${tail})`, async () => {
    const result = await run("cut", ["-c", "4096-", "--output-delimiter=|"], {
      commands: textCommands(), env: { LC_ALL: "C.UTF-8" },
      stdin: chunks(Buffer.concat([Buffer.alloc(4095, 97), Buffer.from(tail + "0a", "hex")]), 4096),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdoutBytes.toString("hex"), tail + "0a");
  });
}

test("cut UTF-8 bytes survive shell stdin, files, pipelines and redirection", async t => {
  const fs = await fixture(Object.fromEntries(cases.slice(0, 4).map((specimen, index) => [`input${index}`, Buffer.from(specimen.input, "hex")])));
  const shell = new Shell({ fs, cwd: "/work", env: { LC_ALL: "C.UTF-8" } }).use(standardCommands());
  t.after(() => shell.dispose());
  for (const [index, specimen] of cases.slice(0, 4).entries()) {
    const command = "cut " + specimen.args.map(argument => `'${argument}'`).join(" ");
    for (const script of [command, `${command} input${index}`, `cat input${index} | ${command} > selected; cat selected`]) {
      const result = await shell.exec(script, { stdin: Buffer.from(specimen.input, "hex") });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), specimen.output, script);
    }
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/selected")).toString("hex"), specimen.output);
    assert.equal(Buffer.from(await readFuseFile(fs, `/work/input${index}`)).toString("hex"), specimen.input);
  }
});
