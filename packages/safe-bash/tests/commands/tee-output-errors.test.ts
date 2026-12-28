import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, Shell, standardCommands } from "../../src/index.js";
import { streamCommands } from "../../src/commands/streams.js";
import { fixture, run } from "./helpers.js";

// Recorded GNU tee behavior for a closed pipe and a full stdout device.
const modes = [
  { option: "", pipeStatus: 141, pipeContinues: false, fullContinues: true },
  { option: "-p", pipeStatus: 0, pipeContinues: true, fullContinues: true },
  { option: "--output-error", pipeStatus: 0, pipeContinues: true, fullContinues: true },
  { option: "--output-error=warn", pipeStatus: 1, pipeContinues: true, fullContinues: true },
  { option: "--output-error=warn-nopipe", pipeStatus: 0, pipeContinues: true, fullContinues: true },
  { option: "--output-error=exit", pipeStatus: 1, pipeContinues: false, fullContinues: false },
  { option: "--output-error=exit-nopipe", pipeStatus: 0, pipeContinues: true, fullContinues: false },
];

for (const mode of modes) for (const code of ["EPIPE", "ENOSPC"] as const) {
  test(`tee ${mode.option || "default"} handles stdout ${code}`, async () => {
    const continues = code === "EPIPE" ? mode.pipeContinues : mode.fullContinues;
    const status = code === "EPIPE" ? mode.pipeStatus : 1;
    for (const append of [false, true]) for (const width of [1, 7, 8]) {
      const payload = Buffer.from("abc\ndef\n");
      const fs = await fixture({ input: payload, a: "old\n", b: "old\n" });
      let writes = 0, consumed = 0, closed = false;
      async function* stdin() {
        const buffer = new Uint8Array(width);
        try {
          for (let offset = 0; offset < payload.length; offset += width) {
            const chunk = payload.subarray(offset, offset + width);
            buffer.set(chunk);
            consumed += chunk.length;
            yield buffer.subarray(0, chunk.length);
          }
        } finally { closed = true; buffer.fill(0); }
      }
      const tee = streamCommands().find(command => command.name === "tee")!;
      const result = await run("tee", [...(mode.option ? [mode.option] : []), ...(append ? ["-a"] : []), "a", "b"], {
        fs, stdin: stdin(), commands: [{ ...tee, execute: context => tee.execute({
          ...context,
          stdout: { async write() { writes++; throw new FsError(code); } },
        }) }],
      });
      assert.equal(result.exitCode, status);
      if (status === 1) assert.match(result.stderr, /tee:.*(?:Broken pipe|No space left on device|ENOSPC|EPIPE)/i);
      else assert.equal(result.stderr, "");
      assert.equal(writes, 1, "retire stdout after its first failure");
      assert.equal(closed, true, "close stdin even when stopping early");
      if (continues) assert.equal(consumed, payload.length);
      for (const path of ["a", "b"]) {
        assert.equal(Buffer.from(await readFuseFile(fs, `/work/${path}`)).toString(),
          (append ? "old\n" : "") + (continues ? payload.toString() : ""));
      }
      assert.deepEqual(await readFuseFile(fs, "/work/input"), new Uint8Array(payload));
    }
  });
}

for (const mode of modes) for (const append of [false, true]) {
  test(`tee ${mode.option || "default"} honors early pipeline closure (append=${append})`, async t => {
    const payload = "abcdefghijk\n".repeat(32768);
    const fs = await fixture({ input: payload, a: "old\n", b: "old\n" });
    const shell = new Shell({ fs, cwd: "/work" }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`cat input | tee ${mode.option} ${append ? "-a" : ""} a b | head -n1; printf '%s\\n' "\${PIPESTATUS[@]}"`, {
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `abcdefghijk\n${mode.pipeContinues ? 0 : 141}\n${mode.pipeStatus}\n0\n`);
    if (mode.pipeStatus === 1) assert.match(result.stderr, /tee:.*(?:Broken pipe|EPIPE)/i);
    else assert.equal(result.stderr, "");
    for (const path of ["a", "b"]) {
      const actual = Buffer.from(await readFuseFile(fs, `/work/${path}`)).toString();
      if (mode.pipeContinues) assert.equal(actual, (append ? "old\n" : "") + payload);
      else assert.ok(actual.length < payload.length, "stop mode does not consume the full input");
    }
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/input")).toString(), payload);
  });
}

test("tee stops reading when its last output fails", async () => {
  let consumed = 0, closed = false;
  async function* stdin() {
    try {
      for (let index = 0; index < 3; index++) { consumed++; yield Uint8Array.of(65); }
    } finally { closed = true; }
  }
  const tee = streamCommands().find(command => command.name === "tee")!;
  const result = await run("tee", ["-p"], {
    stdin: stdin(), commands: [{ ...tee, execute: context => tee.execute({
      ...context, stdout: { async write() { throw new FsError("EPIPE"); } },
    }) }],
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(consumed, 1);
  assert.equal(closed, true);
});

test("tee still honors host cancellation after retiring stdout", async () => {
  const controller = new AbortController();
  let closed = false;
  async function* stdin() {
    try {
      yield Uint8Array.of(65);
      controller.abort(false);
      yield Uint8Array.of(66);
    } finally { closed = true; }
  }
  const fs = await fixture();
  const tee = streamCommands().find(command => command.name === "tee")!;
  await assert.rejects(run("tee", ["-p", "a"], {
    fs, signal: controller.signal, stdin: stdin(), commands: [{ ...tee, execute: context => tee.execute({
      ...context, stdout: { async write() { throw new FsError("EPIPE"); } },
    }) }],
  }), reason => reason === false);
  assert.equal(closed, true);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/a")).toString(), "A");
});
