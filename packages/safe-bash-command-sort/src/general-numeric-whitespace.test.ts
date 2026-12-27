import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createSortCommand } from "./index.js";

// Recorded GNU coreutils 9.4 results, LC_ALL=C. Latin-1 preserves raw input bytes.
const cases = [];
for (const prefix of ["\xa01", " \xa01", "\t\xa01", "\xa0-1", "\xa0Infinity", "\xc2\xa01"]) {
  cases.push(
    { name: `${JSON.stringify(prefix)} stable`, args: ["-gs"], input: `1\n${prefix}\n2\n`, output: `${prefix}\n1\n2\n` },
    { name: `${JSON.stringify(prefix)} unique`, args: ["-gu"], input: `${prefix}\n1\n2\n`, output: `${prefix}\n1\n2\n` },
    { name: `${JSON.stringify(prefix)} reverse`, args: ["-grs"], input: `1\n${prefix}\n2\n`, output: `2\n1\n${prefix}\n` },
    { name: `${JSON.stringify(prefix)} selected key`, args: ["-s", "-t:", "-k2,2g"], input: `mid:1\nbad:${prefix}\nvalid:2\n`, output: `bad:${prefix}\nmid:1\nvalid:2\n` },
  );
}
for (const space of [" ", "\t", "\r", "\v", "\f"]) {
  cases.push({
    name: `ASCII whitespace ${JSON.stringify(space)}`, args: ["-gu"],
    input: `${space}+1\n1\n${space}-2\n-2\n${space}Infinity\ninf\n${space}-Infinity\n-inf\n`,
    output: `${space}-Infinity\n${space}-2\n${space}+1\n${space}Infinity\n`,
  });
}
for (const [value, output] of [
  ["0x1p2", "2\n0x1p2\n4\n"],
  ["0x1p+2", "2\n0x1p+2\n4\n"],
  ["0x1p-2", "0x1p-2\n2\n4\n"],
  ["0x1p+ 2", "0x1p+ 2\n2\n4\n"],
  ["1e 2", "1e 2\n2\n4\n"],
  ["1e+2", "2\n4\n1e+2\n"],
] as const) {
  cases.push({ name: `numeric control ${value}`, args: ["-gs"], input: `${value}\n2\n4\n`, output });
}

for (const row of cases) for (const locale of ["C", "POSIX"]) for (const width of [1, 17]) {
  test(`general numeric ${row.name}, ${locale}, read width ${width}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const output: Uint8Array[] = [], errors: Uint8Array[] = [];
    const bytes = Buffer.from(row.input, "latin1");
    try {
      const result = await createSortCommand().execute({
        command: "sort", args: row.args, fs, cwd: "/", env: { LC_ALL: locale }, signal: new AbortController().signal,
        stdin: (async function* () {
          for (let offset = 0; offset < bytes.length; offset += width) yield bytes.subarray(offset, offset + width);
        })(),
        stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
        stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
        onInternalError(error) { throw error; },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(errors).toString(), "");
      assert.deepEqual(Buffer.concat(output), Buffer.from(row.output, "latin1"));
    } finally {
      await fs.destroy();
    }
  });
}
