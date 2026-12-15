import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createCallerCommand } from "./index.js";

// Recorded GNU Bash 5.2 caller --help output; help returns status 2.
const help = "caller: caller [expr]\n" +
  "    Return the context of the current subroutine call.\n" +
  "    \n" +
  "    Without EXPR, returns \"$line $filename\".  With EXPR, returns\n" +
  "    \"$line $subroutine $filename\"; this extra information can be used to\n" +
  "    provide a stack trace.\n" +
  "    \n" +
  "    The value of EXPR indicates how many call frames to go back before the\n" +
  "    current one; the top frame is frame 0.\n" +
  "    \n" +
  "    Exit Status:\n" +
  "    Returns 0 unless the shell is not executing a shell function or EXPR\n" +
  "    is invalid.\n";

test("caller displays builtin help before checking call frames", async () => {
  for (const frames of [undefined, [], [{ line: 12, name: "outer", file: "/script" }]]) {
    for (const args of [["--help"], ["--help", "ignored"]]) {
      let stdout = "";
      const context = { args, signal: new AbortController().signal,
        stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { write() { assert.fail("help must not write stderr"); } },
      } as unknown as CommandContext;
      const command = createCallerCommand({ ...(frames === undefined ? {} : { frames }),
        limits: { maxArgumentBytes: 13, maxOutputBytes: new TextEncoder().encode(help).length },
      });
      assert.equal((await command.execute(context)).exitCode, 2);
      assert.equal(stdout, help);
    }
  }
});

test("caller help honors argument, output and cancellation limits before writing", async () => {
  const context = { args: ["--help"], signal: new AbortController().signal,
    stdout: { write() { assert.fail("help must be admitted first"); } },
    stderr: { write() { assert.fail("help must not write stderr"); } },
  } as unknown as CommandContext;
  await assert.rejects(async () => createCallerCommand({ limits: { maxArgumentBytes: 5 } }).execute(context), /argument limit/);
  await assert.rejects(async () => createCallerCommand({ limits: { maxOutputBytes: new TextEncoder().encode(help).length - 1 } }).execute(context), /output limit/);
  const reason = new Error("cancelled");
  await assert.rejects(async () => createCallerCommand().execute({ ...context, signal: AbortSignal.abort(reason) }), reason);
});

test("caller treats help after the option terminator as an operand", async () => {
  let stderr = "";
  const context = { args: ["--", "--help"], signal: new AbortController().signal,
    stdout: { write() { assert.fail("invalid operands must not print help"); } },
    stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } as unknown as CommandContext;
  const command = createCallerCommand({ frames: [{ line: 12, name: "outer", file: "/script" }] });
  assert.equal((await command.execute(context)).exitCode, 2);
  assert.equal(stderr, "caller: --help: invalid number\ncaller: usage: caller [expr]\n");
});
