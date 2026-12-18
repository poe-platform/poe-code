import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { FsError } from "safe-bash-contracts/errors";
import { createIdCommand } from "./index.js";

function fixture(args: string[]) {
  const controller = new AbortController();
  const stdout: string[] = [], stderr: string[] = [];
  const context: CommandContext = {
    command: "id", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: controller.signal,
    stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout.push(new TextDecoder().decode(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new TextDecoder().decode(bytes)); } },
  };
  return { controller, context, stdout, stderr };
}

test("cancellation during a diagnostic stops later operands and stdout without a budget hook", async () => {
  const f = fixture(["-u", "absent", "root", "absent2"]);
  const reason = { cancelled: "diagnostic" };
  const sink = f.context.stderr;
  try {
    await assert.rejects(async () => createIdCommand().execute({ ...f.context,
      stderr: { async write(bytes) { await sink.write(bytes); f.controller.abort(reason); } },
    }), error => error === reason);
    assert.deepEqual(f.stderr, ["id: 'absent': no such user\n"]);
    assert.deepEqual(f.stdout, []);
  } finally { await f.context.fs.destroy(); }
});

test("cancellation during final output and early-return writes propagates the exact reason", async () => {
  for (const args of [["-u"], ["--help"], ["--version"], ["--unknown"], ["--user=value"],
    ["-q"], ["-ug"], ["-n"], ["-z"], ["-Z", "root"], ["-Z"], ["-gn"]]) {
    const f = fixture(args);
    const reason = { cancelled: args.join(" ") };
    let writes = 0;
    const sink = { async write() { writes++; f.controller.abort(reason); } };
    try {
      await assert.rejects(async () => createIdCommand({ gid: 12345 }).execute({ ...f.context,
        stdout: sink, stderr: sink,
      }), error => error === reason, args.join(" "));
      assert.equal(writes, 1, args.join(" "));
    } finally { await f.context.fs.destroy(); }
  }
});

test("initial cancellation prevents all output and sink errors retain their identity", async () => {
  for (const failure of ["initial", "stdout", "stderr"] as const) {
    const f = fixture(failure === "stderr" ? ["absent"] : ["-u"]);
    const reason = new FsError("EPIPE");
    if (failure === "initial") f.controller.abort(reason);
    const context = failure === "initial" ? f.context : { ...f.context,
      [failure]: { async write() { throw reason; } },
    };
    try {
      await assert.rejects(async () => createIdCommand().execute(context), error => error === reason);
      assert.deepEqual(f.stdout, []);
      assert.deepEqual(f.stderr, []);
    } finally { await f.context.fs.destroy(); }
  }
});
