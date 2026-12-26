import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-selectors.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");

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
