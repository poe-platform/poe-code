import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-selectors.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");

// Recorded SoX 14.4.2+git20190427-4build4: soxi -r -- -h on a
// 300-byte PCM16 8000 Hz WAV exits 0, prints 8000\n and has empty stderr.
test("soxi honors the option terminator before help and selectors through Rust-WASM", async () => {
  const shell = await createRustWasmBash({
    cwd: "/", forceNative: true,
    files: { "/-h": input, "/--help": input, "/-s": input, "/-x": input, "/--": input },
  });
  try {
    for (const operand of ["-h", "--help", "-s", "-x", "--"]) {
      const result = await shell.exec(`soxi -r -- ${operand}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "8000\n", ""], operand);
    }
    const multiple = await shell.exec("soxi -r -- -h --help -s -x --");
    assert.deepEqual([multiple.exitCode, multiple.stdout, multiple.stderr], [0, "8000\n".repeat(5), ""]);
    const empty = await shell.exec("soxi -r --");
    assert.deepEqual([empty.exitCode, empty.stdout, empty.stderr], [0, "", ""]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi retains owning help and unknown-option errors before the terminator", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/-h": input } });
  try {
    for (const options of ["-h", "--help", "-r -h -- missing.wav", "-r --help -- missing.wav"]) {
      const result = await shell.exec(`soxi ${options}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
        0, "Usage: soxi [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] FILE...\n", "",
      ], options);
    }
    for (const options of ["-x", "--rate", "-rx"]) {
      const result = await shell.exec(`soxi ${options} -- -h`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
        1, "", `soxi: Unsupported info option ${options}\n`,
      ], options);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi terminated operands retain read errors and the input-file bound", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true });
  try {
    const missing = await shell.exec("soxi -r -- -h");
    assert.deepEqual([missing.exitCode, missing.stdout], [1, ""]);
    assert.match(missing.stderr, /ENOENT: no such file or directory.*\/-h/);
    const bounded = await shell.exec(`soxi -r -- ${Array(65).fill("-h").join(" ")}`);
    assert.deepEqual([bounded.exitCode, bounded.stdout, bounded.stderr], [1, "", "soxi: Expected bounded input files\n"]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

// Recorded SoX 14.4.2 precision and encoding values also retained in
// safe-bash-command-sox/src/info-reference.json and report.test.ts.
// Float precision includes the sign bit; it is not the WAV storage width.
for (const [name, format, bits, channels, precision, extensible, encoding] of [
  ["pcm8", 1, 8, 1, 8, false, "Unsigned Integer PCM"],
  ["pcm16-mono", 1, 16, 1, 16, false, "Signed Integer PCM"],
  ["pcm16-stereo", 1, 16, 2, 16, false, "Signed Integer PCM"],
  ["pcm24", 1, 24, 1, 24, false, "Signed Integer PCM"],
  ["pcm32", 1, 32, 1, 32, false, "Signed Integer PCM"],
  ["float32", 3, 32, 1, 25, false, "Floating Point PCM"],
  ["float64", 3, 64, 1, 54, false, "Floating Point PCM"],
  ["extensible-pcm32", 1, 32, 1, 32, true, "Signed Integer PCM"],
  ["extensible-float32", 3, 32, 1, 25, true, "Floating Point PCM"],
]) {
  test(`soxi encoding, signal precision and storage width match recorded SoX: ${name}`, async () => {
    const headerSize = extensible ? 68 : 44;
    const align = channels * bits / 8;
    const wav = Buffer.alloc(headerSize + 8 * align);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(extensible ? 40 : 16, 16);
    wav.writeUInt16LE(extensible ? 0xfffe : format, 20);
    wav.writeUInt16LE(channels, 22);
    wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(8000 * align, 28);
    wav.writeUInt16LE(align, 32);
    wav.writeUInt16LE(bits, 34);
    if (extensible) {
      wav.writeUInt16LE(22, 36);
      wav.writeUInt16LE(bits, 38);
      wav.set([format, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 44);
    }
    wav.write("data", headerSize - 8);
    wav.writeUInt32LE(wav.length - headerSize, headerSize - 4);
    const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": wav } });
    try {
      for (const command of ["soxi", "sox --i"]) {
        for (const [options, expected] of [
          ["-e", encoding], ["-p", precision], ["-b", bits], ["-bp", precision], ["-pb", bits],
          ["-re", encoding], ["-e -r", 8000], ["-er", 8000],
        ]) {
          for (const operand of ["in.wav", "- < in.wav", "in.wav in.wav"]) {
            const line = `${command} ${options} ${operand}`;
            const result = await shell.exec(line);
            const stdout = `${expected}\n`.repeat(operand === "in.wav in.wav" ? 2 : 1);
            assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], line);
          }
        }
        const report = await shell.exec(`${command} in.wav`);
        assert.deepEqual([report.exitCode, report.stderr], [0, ""]);
        assert.ok(report.stdout.includes(`\nPrecision      : ${precision}-bit\n`), report.stdout);
        assert.ok(report.stdout.includes(`\nSample Encoding: ${bits}-bit ${encoding}\n`), report.stdout);
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

// Recorded native SoX 14.4.2+git20190427-4build4 emits 128\n and exits 1
// for either operand order. Diagnostic wording is runtime-specific.
for (const operands of ["in.wav missing.wav", "missing.wav in.wav"]) {
  test(`soxi retains successful reports after input failure: ${operands}`, async () => {
    const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input } });
    try {
      for (const command of ["soxi", "sox --i"]) {
        const result = await shell.exec(`${command} -s ${operands}`);
        assert.deepEqual([result.exitCode, result.stdout], [1, "128\n"]);
        assert.match(result.stderr, /missing\.wav/);
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

test("soxi continues past read and format failures and keeps quiet-mode failure status", async () => {
  const shell = await createRustWasmBash({
    cwd: "/", forceNative: true,
    files: {
      "/in.wav": input, "/bad.wav": "bad", "/bad.aiff": "FORM\0\0\0\x04AIFF",
      "/bad.smp": "SOUND SAMPLE DATA ", "/bad.au": ".snd",
    },
  });
  try {
    for (const command of ["soxi", "sox --i"]) {
      for (const bad of ["missing.wav", "limit.wav", "/", "bad.wav", "bad.aiff", "bad.smp", "bad.au"]) {
        for (const quiet of ["", "-V0"]) {
          const result = await shell.exec(`${command} ${quiet} -r in.wav ${bad} in.wav ${bad}`);
          assert.deepEqual([result.exitCode, result.stdout], [1, "8000\n8000\n"], `${command}/${bad}/${quiet}`);
          assert.equal(result.stderr.split("\n").length - 1, quiet ? 0 : 2);
        }
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

for (const mode of ["input-limit", "memory-limit", "cancel", "read-error"]) {
  test(`soxi operand traversal respects ${mode}`, { skip: !WebAssembly.Suspending }, async () => {
    const raw = createMemoryFuseFileSystem();
    // A recognizable but truncated AU still reaches the metadata reader's
    // memory cap before its format validation.
    await writeFuseFile(raw, "/first.au", Buffer.concat([Buffer.from(".snd"), Buffer.alloc(1024)]));
    await writeFuseFile(raw, "/later.wav", input);
    const controller = new AbortController();
    const reason = new Error("cancel audio inspection");
    let laterLookups = 0;
    let reads = 0;
    const fs = {
      ...raw,
      async lookup(parent, name, options) {
        if (Buffer.from(name).toString() === "later.wav") laterLookups++;
        return raw.lookup(parent, name, options);
      },
      async read(...args) {
        if (++reads === 1 && mode === "read-error") throw new Error("EIO: audio read failed");
        if (mode === "cancel") controller.abort(reason);
        return raw.read(...args);
      },
    };
    const shell = await createRustWasmBash({ cwd: "/", forceNative: true, fs });
    try {
      const operation = shell.exec("soxi -r missing.wav first.au later.wav", {
        signal: controller.signal,
        limits: mode === "input-limit" ? { maxInputBytes: 512 }
          : mode === "memory-limit" ? { maxMemoryBytes: 512 } : {},
      });
      if (mode === "input-limit") await assert.rejects(operation, { limit: "maxInputBytes" });
      else if (mode === "cancel") await assert.rejects(operation, error => error === reason);
      else {
        const result = await operation;
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, mode === "read-error" ? "8000\n" : "");
        assert.match(result.stderr, mode === "read-error" ? /EIO:/ : /limit|memory/);
      }
      assert.equal(laterLookups > 0, mode === "read-error");
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

for (const c of fixture.cases) {
  test(`soxi selectors match recorded native SoX through Rust-WASM: ${c.options}`, async () => {
    assert.equal(createHash("sha256").update(input).digest("hex"), fixture.sha256);
    const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input } });
    try {
      for (const command of [`soxi ${c.options} in.wav`, `soxi ${c.options} - < in.wav`, `sox --i ${c.options} in.wav`]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [c.exitCode, c.stdout, c.stderr], command);
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

test("soxi keeps only the last selector and rejects unknown options", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input } });
  try {
    for (const [options, stdout] of [
      ["-sr", "8000\n"], ["-s -r", "8000\n"], ["-rr", "8000\n"],
      ["-r -r", "8000\n"], ["-rs -cb", "16\n"], ["-rs -a", ""], ["-ar", "8000\n"],
    ]) {
      const result = await shell.exec(`soxi ${options} in.wav`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], options);
    }
    const multiple = await shell.exec("soxi -rs in.wav in.wav");
    assert.deepEqual([multiple.exitCode, multiple.stdout, multiple.stderr], [0, "128\n128\n", ""]);
    for (const options of ["-x", "-rx", "-xr", "-r -x", "-x -r", "--rate", "-ré"]) {
      const result = await shell.exec(`soxi ${options} in.wav`);
      assert.equal(result.exitCode, 1, options);
      assert.equal(result.stdout, "", options);
      assert.match(result.stderr, /^soxi: Unsupported info option /, options);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
