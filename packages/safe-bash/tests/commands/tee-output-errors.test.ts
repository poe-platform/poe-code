import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, resolveFusePath, type FuseFileHandle } from "@poe-code/safe-fs/runtime-core";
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
  test(`tee ${mode.option || "default"} handles named output ${code}`, async () => {
    const continues = code === "EPIPE" ? mode.pipeContinues : mode.fullContinues;
    const status = code === "EPIPE" ? mode.pipeStatus : 1;
    const payload = Uint8Array.of(65, 0, 255, 66, 10, 67, 68, 69);
    for (const append of [false, true]) for (const width of [1, 7, payload.length]) {
      const backing = await fixture({ broken: "old", a: "old", b: "old" });
      const entry = await resolveFusePath(backing, "/work/broken");
      const brokenInode = entry.attr.ino;
      await entry.forget();
      let failures = 0, releases = 0, closed = false;
      const handles = new Set<FuseFileHandle>();
      const fs = {
        ...backing,
        async open(...args: Parameters<typeof backing.open>) {
          const handle = await backing.open(...args);
          handles.add(handle);
          return handle;
        },
        async write(...args: Parameters<NonNullable<typeof backing.write>>) {
          if ((await backing.getattr(args[0], args[1])).ino === brokenInode) { failures++; throw new FsError(code); }
          return backing.write!(...args);
        },
        async append(...args: Parameters<NonNullable<typeof backing.append>>) {
          if ((await backing.getattr(args[0], args[1])).ino === brokenInode) { failures++; throw new FsError(code); }
          return backing.append!(...args);
        },
        async release(...args: Parameters<typeof backing.release>) {
          assert.ok(handles.delete(args[1]), "release each acquired handle once");
          releases++;
          return backing.release(...args);
        },
      };
      async function* stdin() {
        const buffer = new Uint8Array(width);
        try {
          for (let offset = 0; offset < payload.length; offset += width) {
            const chunk = payload.subarray(offset, offset + width);
            buffer.set(chunk);
            yield buffer.subarray(0, chunk.length);
          }
        } finally { closed = true; buffer.fill(0); }
      }
      const result = await run("tee", [...(mode.option ? [mode.option] : []), ...(append ? ["-a"] : []), "a", "broken", "b"], {
        fs, stdin: stdin(), commands: streamCommands(),
      });
      assert.equal(result.exitCode, status);
      if (status === 1) assert.match(result.stderr, /tee:.*(?:Broken pipe|No space left on device|ENOSPC|EPIPE)/i);
      else assert.equal(result.stderr, "");
      assert.equal(failures, 1, "retire the failed destination after its first write");
      assert.equal(handles.size, 0);
      assert.equal(releases, 3);
      assert.equal(closed, true);
      assert.deepEqual(result.stdoutBytes, Buffer.from(continues ? payload : payload.subarray(0, width)));
      for (const path of ["a", "b"]) {
        const bytes = continues ? payload : path === "a" ? payload.subarray(0, width) : new Uint8Array();
        assert.deepEqual(Buffer.from(await readFuseFile(backing, `/work/${path}`)), Buffer.concat([Buffer.from(append ? "old" : ""), bytes]));
      }
    }
  });
}

for (const mode of modes) for (const append of [false, true]) {
  test(`tee ${mode.option || "default"} handles a named pipeline destination (append=${append})`, async t => {
    for (const size of [32768, 131072]) {
      const payload = Uint8Array.from({ length: size }, (_, index) => (index * 19 + 3) % 256);
      for (const route of ["closed descriptor", "healthy descriptor", "stdout"] as const) {
        const fs = await fixture({ "/kept": "old" });
        const shell = new Shell({ fs });
        for (const command of streamCommands()) shell.commands.register(command);
        t.after(() => shell.dispose());
        const named = route !== "stdout";
        const result = await shell.exec(`set -o pipefail; tee ${mode.option} ${append ? "-a" : ""} ${named ? "/dev/fd/9" : ""} /kept ${named ? "9>&1 >/written" : ""} | head -c${route === "healthy descriptor" ? 200000 : 0}`, {
          stdin: payload, env: { LC_ALL: "C" }, signal: AbortSignal.timeout(10000),
        });
        const status = route === "healthy descriptor" ? 0 : mode.pipeStatus;
        assert.equal(result.exitCode, status, route);
        if (status === 1) assert.match(result.stderr, /tee:.*(?:Broken pipe|EPIPE)/i);
        else assert.equal(result.stderr, "");
        assert.deepEqual(result.stdoutBytes, route === "healthy descriptor" ? payload : new Uint8Array());
        const kept = await readFuseFile(fs, "/kept");
        if (route === "healthy descriptor" || mode.pipeContinues) {
          assert.deepEqual(Buffer.from(kept), Buffer.concat([Buffer.from(append ? "old" : ""), payload]));
          if (named) assert.deepEqual(await readFuseFile(fs, "/written"), payload);
        } else assert.ok(kept.length < payload.length, "stop mode leaves the later destination incomplete");
      }
    }
  });
}

test("tee still honors host cancellation after retiring a named pipe", async t => {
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
  const shell = new Shell({ fs });
  for (const command of streamCommands()) shell.commands.register(command);
  t.after(() => shell.dispose());
  await assert.rejects(shell.exec("tee -p /dev/fd/9 /kept 9>&1 >/written | head -c0", {
    stdin: stdin(), signal: controller.signal,
  }), reason => reason === false);
  assert.equal(closed, true);
  assert.deepEqual(await readFuseFile(fs, "/kept"), Uint8Array.of(65));
  assert.deepEqual(await readFuseFile(fs, "/written"), Uint8Array.of(65));
});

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
