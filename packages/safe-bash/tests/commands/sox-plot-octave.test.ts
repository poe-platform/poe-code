import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import reference from "../fixtures/sox-plot-octave.json" with { type: "json" };

test("published SoX emits recorded biquad Octave response text with both plot spellings", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(reference.input, "hex");
  try {
    await writeFuseFile(fs, "/in.wav", input);
    for (const { effect, ...expected } of reference.cases) {
      for (const flags of [["--plot", "octave"], ["--plot=octave"]]) {
        let stdout = "", stderr = "";
        const result = await createSoxCommand().execute({
          command: "sox", args: ["-D", ...flags, "/in.wav", "-n", ...effect],
          fs, cwd: "/", env: {}, stdin: (async function* () {})(),
          signal: AbortSignal.timeout(5000),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected, `${flags.join(" ")} ${effect.join(" ")}`);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
  } finally { await fs.destroy(); }
});

test("published SoX bounds streamed plot output and work", async () => {
  const fs = createMemoryFuseFileSystem();
  const { effect, ...expected } = reference.cases[0]!;
  const maxOutputBytes = Buffer.byteLength(expected.stdout);
  try {
    await writeFuseFile(fs, "/in.wav", Buffer.from(reference.input, "hex"));
    for (const limits of [{ maxOutputBytes: 1 }, { maxOutputBytes: maxOutputBytes - 1 }, { maxOperations: 1 }, { maxOutputBytes }]) {
      let stdout = "", stderr = "";
      const result = await createSoxCommand({ limits }).execute({
        command: "sox", args: ["-D", "--plot=octave", "/in.wav", "-n", ...effect],
        fs, cwd: "/", env: {}, stdin: (async function* () {})(),
        signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (limits.maxOutputBytes === maxOutputBytes) {
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected);
      } else {
        assert.equal(result.exitCode, 1);
        if (limits.maxOutputBytes !== undefined) {
          assert.ok(Buffer.byteLength(stdout) <= limits.maxOutputBytes);
          assert.ok(expected.stdout.startsWith(stdout));
        } else assert.equal(stdout, "");
        assert.ok(stderr.includes("limit exceeded"), stderr);
      }
    }
  } finally { await fs.destroy(); }
});

test("published SoX preserves cancellation and owner budget failures before plot output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", Buffer.from(reference.input, "hex"));
    for (const stop of ["entry", "after input", "owner budget"]) {
      const controller = new AbortController();
      const reason = new Error(`stop plot: ${stop}`);
      let inputRead = false;
      if (stop === "entry") controller.abort(reason);
      const execution = createSoxCommand().execute({
        command: "sox", args: ["-D", "--plot", "octave", "/in.wav", "-n", "lowpass", "1000"],
        fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: controller.signal,
        inputBudget: { maxBytes: 1024, check() {
          inputRead = true;
          if (stop === "after input") controller.abort(reason);
        } },
        checkBudget() { if (stop === "owner budget" && inputRead) throw reason; },
        stdout: { async write() { assert.fail("unexpected plot output"); } },
        stderr: { async write() { assert.fail("unexpected diagnostic output"); } }
      });
      await assert.rejects(async () => execution, error => error === reason);
      assert.equal(inputRead, stop !== "entry");
    }
  } finally { await fs.destroy(); }
});


test("published SoX preserves the off control and stops after the first plotted filter", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", Buffer.from(reference.input, "hex"));
    for (const flags of [["--plot", "off"], ["--plot=off"], ["--plot=octave"]]) {
      let stdout = "", stderr = "";
      const plot = flags[0] === "--plot=octave";
      const result = await createSoxCommand().execute({
        command: "sox", args: ["-D", ...flags, "/in.wav", "-n", "lowpass", "1000", ...(plot ? ["highpass", "1000"] : [])],
        fs, cwd: "/", env: {}, stdin: (async function* () {})(),
        signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
        exitCode: plot ? 2 : 0, stdout: plot ? reference.cases[0]!.stdout : "", stderr: ""
      });
    }
  } finally { await fs.destroy(); }
});
