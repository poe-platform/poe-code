import assert from "node:assert/strict";
import test from "node:test";
import { cancelTurn, scheduleTurn, type TurnHandle } from "../../src/contracts/yield.js";
import { streamCommands } from "../../src/commands/streams.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { fixture, run } from "./helpers.js";

const cases = [
  { command: "cat", args: [], output: "a\nb\n" },
  { command: "cat", args: ["-n"], output: "     1\ta\n     2\tb\n" },
  { command: "wc", args: ["-c"], output: "4\n" },
  { command: "wc", args: ["-l"], output: "2\n" },
  { command: "wc", args: [], output: "      2       2       4\n" },
  { command: "head", args: ["-c", "1"], output: "a" },
  { command: "head", args: ["-n", "1"], output: "a\n" },
  { command: "head", args: ["-c", "-1"], output: "a\nb" },
  { command: "head", args: ["-n", "-1"], output: "a\n" },
  { command: "tail", args: ["-c", "1"], output: "\n" },
  { command: "tail", args: ["-n", "1"], output: "b\n" },
  { command: "tail", args: ["-c", "+2"], output: "\nb\n" },
  { command: "tail", args: ["-n", "+2"], output: "b\n" },
  { command: "tr", args: ["a", "b"], output: "b\nb\n" },
  { command: "tee", args: [], output: "a\nb\n" },
];

for (const { command, args, output } of cases) {
  for (const fallback of [false, true]) test(`${command} ${args.join(" ")} yields while draining empty input (${fallback ? "timer, frozen clock" : "immediate"})`, async t => {
    if (fallback) {
      const immediate = Object.getOwnPropertyDescriptor(globalThis, "setImmediate")!;
      t.after(() => Object.defineProperty(globalThis, "setImmediate", immediate));
      Object.defineProperty(globalThis, "setImmediate", { value: undefined, configurable: true });
      t.mock.method(Date, "now", () => 0);
      t.mock.method(performance, "now", () => 0);
    }
    const controller = new AbortController();
    const reason = fallback ? false : new Error("cancel empty stream");
    const empty = new Uint8Array();
    let pulls = 0, retired = 0, pullsAtAbort = 0;
    let turn: TurnHandle | undefined;
    const stdin = (async function* () {
      try {
        turn = scheduleTurn(() => { pullsAtAbort = pulls; controller.abort(reason); });
        for (; pulls < 1024;) { pulls++; yield empty; }
        yield new TextEncoder().encode("a\nb\n");
      } finally { retired++; }
    })();
    try {
      await assert.rejects(run(command, args, { stdin, signal: controller.signal, commands: streamCommands() }), error => error === reason);
      assert.ok(pulls > 0 && pulls <= 64, `consumed ${pulls} empty chunks`);
      assert.equal(pulls, pullsAtAbort, "no pulls after cancellation");
      assert.equal(retired, 1);
    } finally { cancelTurn(turn); }
  });

  test(`${command} ${args.join(" ")} preserves output across empty chunks`, async () => {
    const empty = new Uint8Array();
    const stdin = (async function* () {
      for (const byte of new TextEncoder().encode("a\nb\n")) {
        for (let index = 0; index < 65; index++) yield empty;
        yield Uint8Array.of(byte);
      }
      for (let index = 0; index < 65; index++) yield empty;
    })();
    const result = await run(command, args, { stdin, commands: streamCommands() });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, output);
  });

  test(`${command} ${args.join(" ")} enforces the SDK wall-clock budget during empty input`, async t => {
    let now = 0, pulls = 0, retired = 0;
    t.mock.method(Date, "now", () => now);
    const shell = new Shell({ fs: await fixture() });
    for (const command of streamCommands()) shell.commands.register(command);
    const empty = new Uint8Array();
    const stdin = (async function* () {
      try {
        now = 26;
        for (; pulls < 1024;) { pulls++; yield empty; }
        yield new TextEncoder().encode("a\nb\n");
      } finally { retired++; }
    })();
    try {
      await assert.rejects(shell.exec([command, ...args].join(" "), {
        stdin, limits: { maxWallClockMs: 25 },
      }), error => error instanceof ShellLimitError && error.limit === "maxWallClockMs");
      assert.ok(pulls > 0 && pulls <= 64, `consumed ${pulls} empty chunks`);
      assert.equal(retired, 1);
    } finally { await shell.dispose(); }
  });

  test(`${command} ${args.join(" ")} retires SDK input after caller cancellation`, async () => {
    const shell = new Shell({ fs: await fixture() });
    for (const command of streamCommands()) shell.commands.register(command);
    const controller = new AbortController();
    const reason = new Error("cancel SDK input");
    const empty = new Uint8Array();
    let pulls = 0, pullsAtAbort = 0, retired = 0;
    let turn: TurnHandle | undefined;
    const stdin = (async function* () {
      try {
        turn = scheduleTurn(() => { pullsAtAbort = pulls; controller.abort(reason); });
        for (; pulls < 1024;) { pulls++; yield empty; }
        yield new TextEncoder().encode("a\nb\n");
      } finally { retired++; }
    })();
    try {
      await assert.rejects(shell.exec([command, ...args].join(" "), { stdin, signal: controller.signal }), error => error === reason);
      // The shell can deliver cancellation before the iterator's return settles.
      await new Promise<void>(resolve => scheduleTurn(resolve));
      assert.ok(pulls > 0 && pulls <= 64, `consumed ${pulls} empty chunks`);
      assert.equal(pulls, pullsAtAbort);
      assert.equal(retired, 1);
    } finally { cancelTurn(turn); await shell.dispose(); }
  });

  test(`${command} ${args.join(" ")} charges only SDK input bytes`, async () => {
    const shell = new Shell({ fs: await fixture() });
    for (const command of streamCommands()) shell.commands.register(command);
    try {
      for (const payload of ["", "a\nb\n"]) {
        const empty = new Uint8Array();
        const stdin = (async function* () {
          for (let index = 0; index < 65; index++) yield empty;
          yield new TextEncoder().encode(payload);
        })();
        const result = await shell.exec([command, ...args].join(" "), {
          stdin, limits: { maxInputBytes: payload.length },
        });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, payload ? output : command === "wc" ? args.length ? "0\n" : "      0       0       0\n" : "");
      }
    } finally { await shell.dispose(); }
  });
}

for (const { command, args } of cases.filter(({ command }) => ["cat", "wc", "head", "tr"].includes(command))) {
  test(`${command} ${args.join(" ")} yields across synchronous and ready asynchronous pulls`, async () => {
    const controller = new AbortController();
    const reason = new Error("cancel ready stream");
    const empty = new Uint8Array();
    let pulls = 0, retired = 0;
    let turn: TurnHandle | undefined;
    const next = (): IteratorResult<Uint8Array> => {
      if (pulls === 0) turn = scheduleTurn(() => controller.abort(reason));
      return pulls++ < 1024 ? { done: false, value: empty } : { done: true, value: undefined };
    };
    const stdin = {
      abortSignal: controller.signal,
      [Symbol.asyncIterator]() { return this; },
      tryNextSync() { return pulls % 2 === 0 ? next() : undefined; },
      async next() { return next(); },
      syncReturn() { retired++; },
      async return() { retired++; return { done: true as const, value: undefined }; },
    };
    try {
      await assert.rejects(run(command, args, { stdin, signal: controller.signal, commands: streamCommands() }), error => error === reason);
      assert.equal(pulls, 64);
      assert.equal(retired, 1);
    } finally { cancelTurn(turn); }
  });
}
