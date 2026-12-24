import assert from "node:assert/strict";
import test from "node:test";
import { Volume } from "memfs";
import { createEngine, runCommand } from "../../src/commands/ssconvert/index.js";

const input = Buffer.from("22c3a920c39f20e282ac20e6bca220f09f9880222c312e320a", "hex");
const args = ["-T", "Gnumeric_stf:stf_assistant", "-O",
  "charset=ASCII transliterate-mode=transliterate locale='de_DE.UTF-8'", "/input.csv", "/output.csv"];

for (const [locale, outputHex] of [
  ["C", "223f20737320455552203f203f222c22312c32220a"],
  ["C.UTF-8", "226520737320455552203f203a2d44222c22312c32220a"]
] as const) {
  test(`published ssconvert uses German decimals with ${locale} process encoding`, async () => {
    const fs = Volume.fromJSON({ "/input.csv": input });
    const engine = createEngine({ codecs: [],
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 10, operations: 100 },
      environment: { env: { LC_ALL: locale, LANG: "C", TZ: "UTC" }, locale: "C", timezone: "UTC" },
      filesystem: {
        async read(uri) { return [new Uint8Array(fs.readFileSync(uri) as Uint8Array)]; },
        async write(uri, data) { fs.writeFileSync(uri, data); }
      }
    });
    try {
      const result = await runCommand(args, engine, { signal: new AbortController().signal,
        stdout: { async write(data) { assert.equal(data.length, 0); } },
        stderr: { async write(data) { assert.equal(new TextDecoder().decode(data), ""); } }
      });
      assert.equal(result.exitCode, 0);
      assert.equal((fs.readFileSync("/output.csv") as Buffer).toString("hex"), outputHex);
      assert.deepEqual(fs.readFileSync("/input.csv"), input);
    } finally { await engine.dispose(); }
  });
}

for (const [limits, message] of [
  [{ inputBytes: input.length - 1 }, "ssconvert input bytes limit exceeded\n"],
  [{ outputBytes: 20 }, "ssconvert output bytes limit exceeded\n"],
  [{ operations: 0 }, "ssconvert operations limit exceeded\n"]
] as const) {
  test(`published German CSV export preserves the destination on ${Object.keys(limits)[0]} exhaustion`, async () => {
    const fs = Volume.fromJSON({ "/input.csv": input, "/output.csv": "keep\n" });
    const errors: string[] = [];
    const engine = createEngine({ codecs: [],
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 10, operations: 100, ...limits },
      environment: { env: { LC_ALL: "C" }, locale: "C", timezone: "UTC" },
      filesystem: {
        async read(uri) { return [new Uint8Array(fs.readFileSync(uri) as Uint8Array)]; },
        async write(uri, data) { fs.writeFileSync(uri, data); }
      }
    });
    try {
      const result = await runCommand(args, engine, { signal: new AbortController().signal,
        stdout: { async write(data) { assert.equal(data.length, 0); } },
        stderr: { async write(data) { errors.push(new TextDecoder().decode(data)); } }
      });
      assert.equal(result.exitCode, 1);
      assert.equal(errors.join(""), message);
      assert.equal(fs.readFileSync("/output.csv", "utf8"), "keep\n");
      assert.deepEqual(fs.readFileSync("/input.csv"), input);
    } finally { await engine.dispose(); }
  });
}
