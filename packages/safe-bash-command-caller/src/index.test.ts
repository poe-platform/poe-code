import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createCallerCommand } from "./index.js";

test("caller bounds arguments and output before writing", async () => {
  const frames = [{ line: 12, name: "outer", file: "/script" }];
  const context = { args: ["0"], signal: new AbortController().signal,
    stdout: { write() { assert.fail("output must be admitted first"); } },
  } as unknown as CommandContext;
  await assert.rejects(async () => createCallerCommand({ frames, limits: { maxArgumentBytes: 0 } }).execute(context), /argument limit/);
  await assert.rejects(async () => createCallerCommand({ frames, limits: { maxOutputBytes: 1 } }).execute(context), /output limit/);
});

test("caller rejects invalid and absent frames without output", async () => {
  const command = createCallerCommand({ frames: [{ line: 1, file: "NULL" }] });
  for (const args of [["0"], ["1"], ["9223372036854775807"], ["--", "-1"]]) {
    const context = { args, signal: new AbortController().signal } as CommandContext;
    assert.equal((await command.execute(context)).exitCode, 1);
  }
});

test("caller returns silently before operand parsing when no frames are active", async () => {
  // Recorded Bash result: absent call-stack arrays yield status 1 and no output.
  for (const options of [{}, { frames: [] }]) {
    const command = createCallerCommand(options);
    for (const args of [["abc"], [], ["0"], ["-x"], ["--", "abc"]]) {
      const context = { args, signal: new AbortController().signal,
        stdout: { write() { assert.fail("caller must not write stdout without frames"); } },
        stderr: { write() { assert.fail("caller must not write stderr without frames"); } },
      } as unknown as CommandContext;
      assert.equal((await command.execute(context)).exitCode, 1);
    }
  }
});

test("caller still bounds arguments and observes cancellation without frames", async () => {
  const context = { args: ["abc"], signal: new AbortController().signal } as CommandContext;
  await assert.rejects(async () => createCallerCommand({ limits: { maxArgumentBytes: 2 } }).execute(context), /argument limit/);
  const reason = new Error("cancelled");
  await assert.rejects(async () => createCallerCommand().execute({ ...context, signal: AbortSignal.abort(reason) }), reason);
});

for (const options of [{}, { frames: [] }]) {
  test(`caller preserves cancellation with no arguments and ${"frames" in options ? "empty" : "omitted"} frames`, async () => {
    const controller = new AbortController();
    const reason = new Error("cancel empty caller");
    controller.abort(reason);
    const context = { args: [], signal: controller.signal,
      stdout: { write() { assert.fail("cancelled caller must not write stdout"); } },
      stderr: { write() { assert.fail("cancelled caller must not write stderr"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createCallerCommand(options).execute(context), error => error === reason);
  });
}

test("caller checks cancellation before accessing frames", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel before frame access");
  controller.abort(reason);
  const command = createCallerCommand({
    get frames() { assert.fail("cancelled caller must not access frames"); },
  });
  const context = { args: [], signal: controller.signal,
    stdout: { write() { assert.fail("cancelled caller must not write stdout"); } },
    stderr: { write() { assert.fail("cancelled caller must not write stderr"); } },
  } as unknown as CommandContext;
  await assert.rejects(async () => command.execute(context), error => error === reason);
});

async function invoke(args: string[], maxOutputBytes?: number) {
  let stdout = "";
  let stderr = "";
  const decoder = new TextDecoder();
  const context = { args, signal: new AbortController().signal,
    stdout: { write(bytes: Uint8Array) { stdout += decoder.decode(bytes); } },
    stderr: { write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } },
  } as unknown as CommandContext;
  const command = createCallerCommand({ frames: [{ line: 12, name: "outer", file: "/script" }],
    ...(maxOutputBytes === undefined ? {} : { limits: { maxOutputBytes } }),
  });
  const result = await command.execute(context);
  return { stdout, stderr, exitCode: result.exitCode };
}

test("caller accepts an option terminator and signed decimal frame indexes", async () => {
  for (const args of [["--", "0"], ["+0"], [" 0 "], ["00"], ["0", "ignored"], ["--", "-0"]]) {
    assert.deepEqual(await invoke(args), { stdout: "12 outer /script\n", stderr: "", exitCode: 0 });
  }
  assert.deepEqual(await invoke(["--"]), { stdout: "12 /script\n", stderr: "", exitCode: 0 });
});

test("caller distinguishes invalid operands from unavailable frames", async () => {
  for (const [operand, reason] of [["-1", "invalid option"], ["abc", "invalid number"],
    ["1.0", "invalid number"], ["", "invalid number"], ["0x0", "invalid hex number"],
    ["00x0", "invalid octal number"], ["0X0", "invalid number"], ["9223372036854775808", "invalid number"]]) {
    assert.deepEqual(await invoke([operand!]), { stdout: "", exitCode: 2,
      stderr: `caller: ${operand}: ${reason}\ncaller: usage: caller [expr]\n` });
  }
  for (const args of [["1"], ["08"], ["--", "-1"], ["9223372036854775807"]]) {
    assert.deepEqual(await invoke(args), { stdout: "", stderr: "", exitCode: 1 });
  }
});

test("caller admits diagnostics before writing", async () => {
  await assert.rejects(invoke(["bad"], 1), /output limit/);
});

test("caller accepts the recorded Bash 5.3 trailing-LF frame operand", async () => {
  // GNU Bash 5.3.0(1)-release, LC_ALL=C: recorded nested.sh frame/output.
  // Only the absolute script path is normalized; frames are injected, not inferred.
  const command = createCallerCommand({ frames: [{ line: 12, name: "middle", file: "/nested.sh" }] });
  let stdout = "";
  let stderr = "";
  const context = { args: ["0\n"], signal: new AbortController().signal,
    stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } as unknown as CommandContext;
  const { exitCode } = await command.execute(context);
  assert.deepEqual({ stdout, stderr, exitCode }, { stdout: "12 middle /nested.sh\n", stderr: "", exitCode: 0 });
  assert.deepEqual(await invoke(["0"]), { stdout: "12 outer /script\n", stderr: "", exitCode: 0 });
  assert.deepEqual(await invoke(["\u00a00"]), { stdout: "", exitCode: 2,
    stderr: "caller: \u00a00: invalid number\ncaller: usage: caller [expr]\n" });
});

test("caller rejects nonnumeric whitespace without looking up a frame", async () => {
  for (const operand of ["0\u00a0", "\u00a00", "\u20030", "\ufeff0", "0\u2003", "0\ufeff", " \t", "\n+\t", "0\n0"]) {
    assert.deepEqual(await invoke([operand]), { stdout: "", exitCode: 2,
      stderr: `caller: ${operand}: invalid number\ncaller: usage: caller [expr]\n` });
  }
});

test("caller accepts C-locale whitespace around decimal operands", async () => {
  // Bash 5.3 valid_number uses strtoimax and trailing isspace in the C locale.
  for (const operand of ["\t0", "\n0", "\r0", "\v0", "\f0", "0\t", "0\r", "0\v", "0\f", " \t\n\r\v\f+0 \t\n\r\v\f", "\t-0\n"]) {
    assert.deepEqual(await invoke([operand]), { stdout: "12 outer /script\n", stderr: "", exitCode: 0 });
  }
});

for (const operand of ["09223372036854775808", "09223372036854775808x", "09223372036854775808é"]) {
  test(`caller classifies leading-zero overflow and admits its complete UTF-8 diagnostic: ${operand}`, async () => {
    const stderr = `caller: ${operand}: invalid octal number\ncaller: usage: caller [expr]\n`;
    const bytes = new TextEncoder().encode(stderr).byteLength;
    assert.deepEqual(await invoke([operand], bytes), { stdout: "", stderr, exitCode: 2 });
    const context = { args: [operand], signal: new AbortController().signal,
      stdout: { write() { assert.fail("invalid operands must not write stdout"); } },
      stderr: { write() { assert.fail("diagnostics must be admitted before writing"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createCallerCommand({
      frames: [{ line: 12, name: "outer", file: "/script" }],
      limits: { maxOutputBytes: bytes - 1 },
    }).execute(context), /output limit/);
  });
}

test("caller interprets a valid leading-zero operand as decimal frame eight", async () => {
  let stdout = "";
  const context = { args: ["08"], signal: new AbortController().signal,
    stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write() { assert.fail("valid decimal frame must not write stderr"); } },
  } as unknown as CommandContext;
  const frames = Array.from({ length: 9 }, (_, index) => ({ line: index + 1, name: `frame${index}`, file: "/script" }));
  assert.equal((await createCallerCommand({ frames }).execute(context)).exitCode, 0);
  assert.equal(stdout, "9 frame8 /script\n");
});
