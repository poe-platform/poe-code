import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  createCommandArguments,
  CommandRegistry,
  type CommandContext
} from "safe-bash-contracts/command";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createHtmlqCommand, htmlq, htmlqCommands, HtmlError } from "./index.js";
import { defaultHtmlLimits, HtmlBudget, HtmlCancellationError } from "./contracts.js";

test("every htmlq quota defaults to unlimited in the engine", () => {
  const budget = new HtmlBudget({ signal: new AbortController().signal });
  for (const key of Object.keys(defaultHtmlLimits) as (keyof typeof defaultHtmlLimits)[]) {
    assert.equal(budget.limits[key], Infinity, key);
    assert.doesNotThrow(() => budget.charge(key, Number.MAX_SAFE_INTEGER), key);
  }
});

for (const value of [undefined, Infinity, Number.MAX_SAFE_INTEGER]) {
  test(`htmlq accepts ${value} for every limit in CLI and SDK execution`, async () => {
    for (const key of Object.keys(defaultHtmlLimits)) {
      for (const api of ["cli", "sdk"]) {
        const sample = await fixture(["-t", "p"]);
        const options = { limits: { [key]: value } };
        const result = api === "cli"
          ? await createHtmlqCommand(options).execute(sample.context)
          : await htmlq(sample.context, options);
        assert.equal(result.exitCode, 0, `${api}: ${key}`);
        assert.equal(sample.text(), "X\n");
      }
    }
  });
}
async function fixture(argv: readonly string[], input = "<p>X</p>") {
  const carrier = createCommandArguments(argv),
    output: Uint8Array[] = [],
    errors: Uint8Array[] = [],
    cleanups: (() => void | Promise<void>)[] = [];
  const files = createMemoryFuseFileSystem();
  await mkdirFusePath(files, "/vfs");
  await writeFuseFile(files, "/vfs/in", new TextEncoder().encode(input));
  const context = {
    command: "htmlq",
    args: carrier.args,
    argumentValues: carrier,
    cwd: "/vfs",
    env: {},
    signal: new AbortController().signal,
    stdin: (async function* () {
      yield new TextEncoder().encode(input);
    })(),
    stdout: {
      async write(bytes: Uint8Array) {
        output.push(bytes.slice());
      }
    },
    stderr: {
      async write(bytes: Uint8Array) {
        errors.push(bytes.slice());
      }
    },
    registerCleanup(fn: () => void | Promise<void>) {
      cleanups.push(fn);
    },
    fs: files
  } as unknown as CommandContext;
  return {
    context,
    files,
    output,
    errors,
    cleanups,
    text: () => output.map((b) => new TextDecoder().decode(b)).join("")
  };
}
test("general sibling output preserves the partial text at the newline quota", async () => {
  const input = "<p>Earlier</p>".repeat(32) + "<h2>Authentication</h2><p>Use a token.</p>";
  for (const outputBytes of [12, 13]) {
    const sample = await fixture(["-t", "h2 ~ p", "-f", "in"], input);
    const result = await createHtmlqCommand({ limits: { outputBytes } }).execute(sample.context);
    assert.equal(result.exitCode, outputBytes === 12 ? 1 : 0);
    assert.equal(sample.text(), outputBytes === 12 ? "Use a token." : "Use a token.\n");
    assert.deepEqual(sample.errors, []);
    for (const cleanup of sample.cleanups.reverse()) await cleanup();
  }
});

test("htmlq permits depth beyond its former default and accepts explicit Infinity", async () => {
  const input = "<div>".repeat(257) + "<p>value</p>" + "</div>".repeat(257);
  for (const limits of [undefined, { depth: Infinity }, { depth: 256 }]) {
    const sample = await fixture(["-t", "p"], input);
    const result = await createHtmlqCommand(limits ? { limits } : {}).execute(sample.context);
    assert.equal(result.exitCode, limits?.depth === 256 ? 1 : 0);
    if (result.exitCode === 0) assert.equal(sample.text(), "value\n");
  }
});

test("htmlq retained ranges preserve finite input admission", async () => {
  for (const inputBytes of [undefined, Infinity, 2]) {
    const sample = await fixture(["-t", "p", "-f", "in"]);
    const bounds: number[] = [];
    const fs = { ...sample.context.fs, ...retainedFixture(sample.context.fs, async (path, options) => {
      bounds.push(options.maxBytes);
      return readFuseFile(sample.files, path);
    }) };
    const result = await htmlq({ ...sample.context, fs }, { limits: inputBytes === undefined ? {} : { inputBytes } });
    assert.equal(result.exitCode, inputBytes === 2 ? 1 : 0);
    assert.deepEqual(bounds, [inputBytes === 2 ? 2 : 65536]);
    assert.equal(sample.text(), inputBytes === 2 ? "" : "X\n");
  }
});

test("help and version flags succeed through CLI and SDK without input or VFS access", async () => {
  const unavailable = {
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      throw new Error("informational flags must not read stdin");
    }
  };
  const fs = new Proxy({} as CommandContext["fs"], {
    get() { throw new Error("informational flags must not access the VFS"); }
  });
  for (const [flag, option] of [["--help", "help"], ["-h", "help"], ["--version", "version"], ["-V", "version"]] as const) {
    const argv = ["-f", "missing", "-o", "untouched", flag];
    const cli = await fixture(argv), sdk = await fixture([]), typed = await fixture([]);
    assert.equal((await createHtmlqCommand().execute({ ...cli.context, stdin: unavailable, fs })).exitCode, 0, flag);
    for (const result of [
      await htmlq({ ...sdk.context, stdin: unavailable, fs }, { argv }),
      await htmlq({ ...typed.context, stdin: unavailable, fs }, { [option]: true, filename: "missing", output: "untouched" })
    ]) {
      assert.equal(result.exitCode, 0, flag);
      assert.equal(result.accounting.inputBytes, 0);
    }
    if (option === "help") {
      assert.ok(cli.text().includes("Usage: htmlq [OPTIONS] [SELECTOR]"));
      assert.ok(cli.text().includes("-h, --help"));
      assert.ok(cli.text().includes("-V, --version"));
    } else {
      assert.equal(cli.text(), "htmlq 0.5.0 (safe-bash virtual implementation)\n");
    }
    assert.deepEqual(sdk.output, cli.output);
    assert.deepEqual(typed.output, cli.output);
    for (const f of [cli, sdk, typed]) assert.deepEqual(f.errors, []);
  }
});
test("informational output observes limits and propagates sink failures and cancellation", async () => {
  for (const flag of ["--help", "--version"]) {
    const limited = await fixture([flag]);
    const result = await htmlq(limited.context, { limits: { outputBytes: 1 } });
    assert.equal(result.exitCode, 1);
    assert.ok(result.error instanceof HtmlError);
    assert.equal(result.error.code, "E_LIMIT");
    assert.equal(result.error.resource, "outputBytes");
    assert.equal(limited.text(), "");

    const failed = await fixture([flag]), failure = new Error("informational sink failed");
    await assert.rejects(htmlq({ ...failed.context, stdout: {
      async write() { throw failure; }
    } }), error => error === failure);
    assert.deepEqual(failed.errors, []);

    const cancelled = await fixture(["-o", "unused", flag]), consumer = new AbortController();
    consumer.abort(new Error("informational stdout closed"));
    await assert.rejects(htmlq({ ...cancelled.context, stdout: {
      async write() { assert.fail("closed consumer must not receive output"); },
      ownedOutput: { consumerClosed: consumer.signal, async write() { assert.fail("closed consumer must not receive output"); } }
    } }), error => error === consumer.signal.reason);
    assert.deepEqual(cancelled.errors, []);
  }
});
test("pretty CLI and SDK preserve htmlq 0.5.0 spacing after block void elements", async () => {
  for (const [input, expected] of [
    ['<head><base href="/"><title>T</title></head>', '\n<html>\n  <head>\n    <base href="/">\n    \n    <title>\n      T\n    </title>\n  </head>\n  <body>\n  </body>\n</html>\n'],
    ['<p>a<br>b</p>', '\n<html>\n  <head>\n  </head>\n  <body>\n    <p>\n      a\n      <br>\n      \n      b\n    </p>\n  </body>\n</html>\n'],
    ['<p>a<img src="x">b</p>', '\n<html>\n  <head>\n  </head>\n  <body>\n    <p>\n      a<img src="x">b\n    </p>\n  </body>\n</html>\n']
  ]) {
    const cli = await fixture(["html", "-p", "-f", "in"], input);
    const sdk = await fixture([], input);
    assert.equal((await createHtmlqCommand().execute(cli.context)).exitCode, 0);
    assert.equal((await htmlq(sdk.context, { selector: "html", pretty: true, filename: "in" })).exitCode, 0);
    assert.equal(cli.text(), expected);
    assert.deepEqual(cli.output, sdk.output);
    assert.deepEqual(cli.errors, []);
    assert.deepEqual(sdk.errors, []);
    await Promise.all([...cli.cleanups, ...sdk.cleanups].map((fn) => fn()));
  }
});
test("CLI and SDK share argv validation and projection, opt-in registration", async () => {
  const cli = await fixture(["p", "-t"]),
    sdk = await fixture([]);
  assert.equal((await createHtmlqCommand().execute(cli.context)).exitCode, 0);
  assert.equal((await htmlq(sdk.context, { argv: ["p", "-t"] })).exitCode, 0);
  assert.equal(cli.text(), "X\n");
  assert.deepEqual(cli.output, sdk.output);
  const registry = new CommandRegistry();
  htmlqCommands().setup({ commands: registry } as never);
  assert.ok(registry.get("htmlq"));
  await Promise.all(cli.cleanups.map((fn) => fn()));
});
test("CLI and SDK preserve CSS CRLF escapes and reject unescaped newlines", async () => {
  for (const selector of ['[title="a\\\r\nb"]', "#\\61\r\nb", '[title="a\r\nb"]']) {
    const argv = [selector, "-t"];
    const input = '<p id="ab" title="ab">joined</p>';
    const cli = await fixture(argv, input),
      sdk = await fixture([], input);
    const cliResult = await createHtmlqCommand().execute(cli.context);
    const sdkResult = await htmlq(sdk.context, { argv });
    assert.equal(cliResult.exitCode, selector.includes("a\r\nb") ? 1 : 0);
    assert.equal(sdkResult.exitCode, cliResult.exitCode);
    assert.deepEqual(cli.output, sdk.output);
    assert.deepEqual(cli.errors, sdk.errors);
    assert.equal(cli.text(), cliResult.exitCode === 0 ? "joined\n" : "");
    await Promise.all([...cli.cleanups, ...sdk.cleanups].map((fn) => fn()));
  }
});
test("VFS same input/output reads fully before protected publication; failed query preserves file", async () => {
  const f = await fixture(["p", "-t", "-f", "in", "-o", "in"]);
  assert.equal((await createHtmlqCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.files, "/vfs/in")), "X\n");
  assert.equal(f.output.length, 0);
  const bad = await fixture(["[", "-f", "in", "-o", "in"]);
  assert.equal((await createHtmlqCommand().execute(bad.context)).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(bad.files, "/vfs/in")), "<p>X</p>");
});
test("closed sinks and cleanup failures are observed", async () => {
  const f = await fixture(["p"]);
  const failure = new Error("sink closed");
  const context = {
    ...f.context,
    stdout: {
      async write() {
        throw failure;
      }
    }
  };
  await assert.rejects(
    async () => await createHtmlqCommand().execute(context),
    (e: unknown) => e === failure
  );
  const invalid = await fixture(["--tex"]);
  assert.equal((await createHtmlqCommand().execute(invalid.context)).exitCode, 2);
  assert.equal(invalid.text(), "");
});
test("limits accept larger ceilings; cancellation releases pending source once", async () => {
  assert.doesNotThrow(() => createHtmlqCommand({ limits: { inputBytes: Number.MAX_SAFE_INTEGER } }));
  const f = await fixture(["p"]),
    controller = new AbortController();
  let returned = 0;
  const source = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          controller.abort();
          return new Promise<IteratorResult<Uint8Array>>(() => {});
        },
        async return() {
          returned++;
          return { done: true as const, value: undefined };
        }
      };
    }
  };
  await assert.rejects(
    async () =>
      await createHtmlqCommand().execute({ ...f.context, signal: controller.signal, stdin: source })
  );
  assert.equal(returned, 1);
  await Promise.all(f.cleanups.map((fn) => fn()));
});
for (const api of ["command", "sdk"] as const) for (const phase of ["before", "read"] as const) {
  for (const reason of [new Error("caller cancelled"), { cancellation: true }, 0, false, null, "", undefined]) {
    test(`${api} preserves ${String(reason)} cancellation identity ${phase} input`, async () => {
      const f = await fixture(["p"]), controller = new AbortController();
      let reads = 0, returned = 0;
      if (phase === "before") controller.abort(reason);
      const context = { ...f.context, signal: controller.signal, stdin: {
        [Symbol.asyncIterator]() { return {
          next() {
            reads++;
            controller.abort(reason);
            return new Promise<IteratorResult<Uint8Array>>(() => {});
          },
          async return() { returned++; return { done: true as const, value: undefined }; }
        }; }
      } };
      await assert.rejects(async () => api === "command"
        ? await createHtmlqCommand().execute(context) : await htmlq(context),
      error => error === controller.signal.reason);
      assert.equal(reads, phase === "read" ? 1 : 0);
      assert.equal(returned, phase === "read" ? 1 : 0);
      assert.equal(f.output.length, 0);
      assert.equal(f.errors.length, 0);
      await Promise.all(f.cleanups.map(fn => fn()));
    });
  }
}
test("caller cancellation does not replace foreign failures with cancellation-shaped codes", async () => {
  const foreign = new HtmlError("E_CANCELLED", "foreign cancellation");
  const other = new AbortController();
  other.abort(new Error("another invocation cancelled"));
  const unrelated = new HtmlCancellationError(other.signal);
  for (const failure of [foreign, unrelated, { code: "E_CANCELLED" }, new AggregateError([foreign, unrelated, { code: "E_CANCELLED" }], "foreign failures")]) {
    const f = await fixture(["p", "-o", "out"]), controller = new AbortController();
    const context = { ...f.context, signal: controller.signal, fs: {
      ...f.context.fs,
      async lookup() { controller.abort(new Error("caller cancelled")); throw failure; }
    } };
    await assert.rejects(() => htmlq(context), error => error === failure);
    assert.equal(f.output.length, 0);
    assert.equal(f.errors.length, 0);
  }
});
test("exhausted output and work budgets return structured failure without unaccounted diagnostics", async () => {
  const f = await fixture(["p", "-t"], "<p>A</p><p>B</p>");
  const result = await htmlq(f.context, { limits: { outputBytes: 3 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.error?.code, "E_LIMIT");
  assert.equal(result.accounting.outputBytes, 3);
  assert.equal(f.errors.length, 0);
  assert.ok(result.accounting.inputBytes > 0);
  assert.ok(result.accounting.decodedBytes > 0);
  const work = await fixture(["p"]);
  const limited = await htmlq(work.context, { limits: { work: 0 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.accounting.work, 0);
  assert.equal(work.errors.length, 0);
});
test("parent input budgets remain enforced and byte argv cannot collapse invalid UTF8", async () => {
  const f = await fixture(["p"]);
  const failure = new Error("host input ceiling");
  await assert.rejects(
    async () =>
      await createHtmlqCommand().execute({
        ...f.context,
        inputBudget: {
          maxBytes: 1,
          check() {
            throw failure;
          }
        }
      }),
    (e) => e === failure
  );
  const invalid = await fixture([]),
    carrier = createCommandArguments([shellValueFromBytes(Uint8Array.of(255))]);
  const result = await createHtmlqCommand().execute({
    ...invalid.context,
    args: carrier.args,
    argumentValues: carrier
  });
  assert.equal(result.exitCode, 2);
  assert.equal(invalid.text(), "");
});
test("output consumer closure cancels pending input and awaits its cleanup", async () => {
  const f = await fixture(["p"]),
    consumer = new AbortController();
  let returned = 0;
  const source = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          consumer.abort(new Error("consumer closed"));
          return new Promise<IteratorResult<Uint8Array>>(() => {});
        },
        async return() {
          returned++;
          return { done: true as const, value: undefined };
        }
      };
    }
  };
  const sink = {
    async write() {},
    ownedOutput: { consumerClosed: consumer.signal, async write() {} }
  };
  const running = createHtmlqCommand().execute({ ...f.context, stdin: source, stdout: sink });
  let observed: unknown;
  const ended = await Promise.race([
    Promise.resolve(running).then(
      () => "resolved",
      error => { observed = error; return "rejected"; }
    ),
    new Promise<string>((resolve) => setImmediate(() => resolve("pending")))
  ]);
  assert.equal(ended, "rejected");
  assert.equal(observed, consumer.signal.reason);
  assert.equal(returned, 1);
});
test("command source admission preserves cross-realm bytes and cancellation cleanup failures", async () => {
  const { runInNewContext } = await import("node:vm");
  const f = await fixture(["p", "-t"]);
  const bytes = runInNewContext("Uint8Array.of(60,112,62,88,60,47,112,62)") as Uint8Array;
  assert.equal(
    (
      await createHtmlqCommand().execute({
        ...f.context,
        stdin: (async function* () {
          yield bytes;
        })()
      })
    ).exitCode,
    0
  );
  assert.equal(f.text(), "X\n");
  const cancelled = await fixture(["p"]),
    controller = new AbortController();
  const reason = new Error("caller cancellation with cleanup failure");
  const source = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          controller.abort(reason);
          return new Promise<IteratorResult<Uint8Array>>(() => {});
        },
        async return(): Promise<IteratorResult<Uint8Array>> {
          throw 0;
        }
      };
    }
  };
  await assert.rejects(
    async () =>
      await createHtmlqCommand().execute({
        ...cancelled.context,
        stdin: source,
        signal: controller.signal
      }),
    (error: unknown) => error instanceof AggregateError && error.errors[0] === reason && error.errors[1] === 0
  );
});
test("late read completion cannot call parent budgets after invocation cleanup", async () => {
  const f = await fixture(["p"]),
    controller = new AbortController();
  let resolve!: (result: IteratorResult<Uint8Array>) => void,
    checks = 0;
  const source = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          controller.abort();
          return new Promise<IteratorResult<Uint8Array>>((complete) => {
            resolve = complete;
          });
        },
        async return() {
          return { done: true as const, value: undefined };
        }
      };
    }
  };
  await assert.rejects(
    async () =>
      await createHtmlqCommand().execute({
        ...f.context,
        stdin: source,
        signal: controller.signal,
        inputBudget: {
          maxBytes: 100,
          check() {
            checks++;
          }
        }
      })
  );
  resolve({ done: false, value: new TextEncoder().encode("<p>X</p>") });
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(checks, 0);
});
test("native publication preserves aliased input and failed projections", async () => {
  const f = await fixture(["p", "-t", "-f", "in", "-o", "in"]);
  assert.equal((await createHtmlqCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.files, "/vfs/in")), "X\n");
  const old = new TextEncoder().encode("<p>X</p>");
  await writeFuseFile(f.files, "/vfs/in", old);
  const carrier = createCommandArguments(["[", "-f", "in", "-o", "in"]);
  assert.equal((await createHtmlqCommand().execute({ ...f.context,
    args: carrier.args, argumentValues: carrier })).exitCode, 1);
  assert.deepEqual(await readFuseFile(f.files, "/vfs/in"), old);
});

test("grouped and attached options preserve CLI and typed SDK parity", async () => {
  const input = '<p id="x"> <b>A</b> </p>';
  const cli = await fixture(["-tipaid", "-fin", "p"], input);
  const sdk = await fixture([], input);
  assert.equal((await createHtmlqCommand().execute(cli.context)).exitCode, 0);
  assert.equal(
    (
      await htmlq(sdk.context, {
        selector: "p",
        filename: "in",
        text: true,
        ignoreWhitespace: true,
        pretty: true,
        attributes: ["id"]
      })
    ).exitCode,
    0
  );
  assert.equal(cli.text(), "x\n");
  assert.deepEqual(sdk.output, cli.output);
  const text = await fixture(["p", "-ti"], input);
  assert.equal((await createHtmlqCommand().execute(text.context)).exitCode, 0);
  assert.equal(text.text(), "A\n\n");
});
test("literal operands and unknown grouped flags fail consistently", async () => {
  for (const [argv, message] of [
    [["-tx"], "Unknown option -x"], [["--unknown=id"], "Unknown option --unknown"],
    [["--tex"], "Unknown option --tex"], [["-a"], "Missing value for -a"]
  ] as const) {
    const f = await fixture(argv);
    assert.equal((await createHtmlqCommand().execute(f.context)).exitCode, 2);
    assert.equal(new TextDecoder().decode(f.errors[0]), `htmlq: E_ARGUMENT: ${message}\n`);
    assert.equal(f.text(), "");
  }
  const literal = await fixture(["-t", "--", "p"]);
  assert.equal((await createHtmlqCommand().execute(literal.context)).exitCode, 0);
  assert.equal(literal.text(), "X\n");
  const mixed = await fixture([]);
  assert.equal((await htmlq(mixed.context, { argv: ["p"], text: true })).exitCode, 2);
});
test("nonrepeatable native options reject duplicate short and long spellings before VFS I/O", async () => {
  for (const [argv, option] of [
    [["-tt"], "-t"], [["-B", "--detect-base"], "--detect-base"],
    [["-i", "--ignore-whitespace"], "--ignore-whitespace"],
    [["-p", "--pretty"], "--pretty"], [["-fin", "--filename=in"], "--filename"],
    [["-oout", "--output=out"], "--output"],
    [["-bhttps://a.test", "--base=https://b.test"], "--base"]
  ] as const) {
    const cli = await fixture(argv), sdk = await fixture([]);
    let reads = 0;
    const fs = { ...cli.context.fs, open() { reads++; throw new Error("unexpected VFS read"); } };
    assert.equal((await createHtmlqCommand().execute({ ...cli.context, fs })).exitCode, 2);
    assert.equal((await htmlq({ ...sdk.context, fs }, { argv })).exitCode, 2);
    assert.equal(reads, 0);
    assert.equal(cli.text(), "");
    assert.equal(new TextDecoder().decode(cli.errors[0]), `htmlq: E_ARGUMENT: Repeated option ${option}\n`);
    assert.deepEqual(cli.errors, sdk.errors);
  }
});
test("repeatable native attribute and removal options retain order across spellings", async () => {
  const input = '<p id="x" title="y"><b>A</b><i>B</i></p>';
  const cli = await fixture(["p", "-aid", "--attributes=title", "-rb", "--remove-nodes=i"], input);
  const sdk = await fixture([], input);
  assert.equal((await createHtmlqCommand().execute(cli.context)).exitCode, 0);
  assert.equal((await htmlq(sdk.context, { selector: "p", attributes: ["id", "title"], removeNodes: ["b", "i"] })).exitCode, 0);
  assert.equal(cli.text(), "x\ny\n");
  assert.deepEqual(cli.output, sdk.output);
});
test("separate dash-prefixed filenames work in CLI and SDK", async () => {
  const cli = await fixture(["p", "--filename", "-input", "-t"]), sdk = await fixture([]);
  for (const f of [cli, sdk]) await writeFuseFile(f.files, "/vfs/-input", new TextEncoder().encode("<p>literal</p>"));
  assert.equal((await createHtmlqCommand().execute(cli.context)).exitCode, 0);
  assert.equal((await htmlq(sdk.context, { selector: "p", filename: "-input", text: true })).exitCode, 0);
  assert.equal(cli.text(), "literal\n");
  assert.deepEqual(cli.output, sdk.output);
});
test("short value options accept equals attachment and typed SDK snapshots arrays", async () => {
  const cli = await fixture(["p", "-a=id"], '<p id="x">A</p>');
  assert.equal((await createHtmlqCommand().execute(cli.context)).exitCode, 0);
  assert.equal(cli.text(), "x\n");
  const sdk = await fixture([], '<p id="x">A</p>');
  const attributes = ["id"];
  const pending = htmlq(sdk.context, { selector: "p", attributes });
  attributes[0] = "missing";
  assert.equal((await pending).exitCode, 0);
  assert.equal(sdk.text(), "x\n");
});
test("typed SDK maps every option to the literal CLI VFS invocation", async () => {
  const input = '<base href="https://e.test/"><a href="child"><b>A</b>B</a>';
  const cli = await fixture(
    ["a", "-fin", "-oout", "-bhttps://fallback.test/", "-B", "-rb", "-ahref"],
    input
  );
  const sdk = await fixture([], input);
  assert.equal((await createHtmlqCommand().execute(cli.context)).exitCode, 0);
  assert.equal(
    (
      await htmlq(sdk.context, {
        selector: "a",
        filename: "in",
        output: "out",
        base: "https://fallback.test/",
        detectBase: true,
        removeNodes: ["b"],
        attributes: ["href"]
      })
    ).exitCode,
    0
  );
  assert.deepEqual(await readFuseFile(sdk.files, "/vfs/out"), await readFuseFile(cli.files, "/vfs/out"));
  assert.equal(new TextDecoder().decode(await readFuseFile(sdk.files, "/vfs/out")), "https://e.test/child\n");
});

test("cancellation during output stops later writes and invocation cleanup is idempotent", async () => {
  const f = await fixture(["p", "-t"], "<p>A</p><p>B</p>"), controller = new AbortController();
  let writes = 0;
  const context = { ...f.context, signal: controller.signal, stdout: {
    async write(bytes: Uint8Array) {
      writes++;
      f.output.push(bytes.slice());
      controller.abort(new Error("stop after admitted prefix"));
    }
  } };
  await assert.rejects(() => htmlq(context), error => error === controller.signal.reason);
  assert.equal(writes, 1);
  assert.equal(f.text(), "A");
  assert.equal(f.errors.length, 0);
  await Promise.all(f.cleanups.map(fn => fn()));
  await Promise.all(f.cleanups.map(fn => fn()));
  assert.equal(writes, 1);
});

test("unqualified output metadata rejects publication before consuming input", async () => {
  const f = await fixture(["p", "-t", "-o", "in"]);
  let mutations = 0;
  const core = f.context.fs;
  const fs = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) {
      const entry = await core.lookup(...args);
      return { ...entry, attr: { ...entry.attr, preserveIdentityPublication: false } };
    },
    async publish() { mutations++; throw new Error("unqualified publication"); }
  };
  const result = await htmlq({ ...f.context, fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.error?.code, "E_UNSUPPORTED");
  assert.equal(mutations, 0);
  assert.deepEqual(await readFuseFile(f.files, "/vfs/in"), new TextEncoder().encode("<p>X</p>"));
  assert.equal(f.output.length, 0);
});

test("closed stdout does not cancel independent file input/output with retained reads", async () => {
  const f = await fixture(["p", "-t", "-f", "in", "-o", "out"]);
  const consumer = new AbortController();
  consumer.abort(new Error("stdout consumer closed"));
  const fs = { ...f.context.fs, ...retainedFixture(f.context.fs, async (path) => await readFuseFile(f.files, path)) };
  const result = await htmlq({ ...f.context, fs, stdout: {
    async write() { throw new Error("unexpected stdout write"); },
    ownedOutput: { consumerClosed: consumer.signal, async write() { throw new Error("unexpected stdout write"); } }
  } });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(f.files, "/vfs/out"), new TextEncoder().encode("X\n"));
  assert.equal(f.output.length, 0);
});

test("retained VFS read cancellation drains admitted read work before cleanup settles", async () => {
  const f = await fixture(["p", "-t", "-f", "in", "-o", "out"]), controller = new AbortController();
  let complete!: (data: Uint8Array) => void, reading!: () => void, cleaned = false;
  const started = new Promise<void>(resolve => { reading = resolve; });
  const fs = { ...f.context.fs, ...retainedFixture(f.context.fs, async (_path, options) => {
    assert.equal(options?.signal?.aborted, false);
    reading();
    return new Promise<Uint8Array>(resolve => { complete = resolve; });
  }) };
  const running = htmlq({ ...f.context, fs, signal: controller.signal });
  const ended = running.then(() => { cleaned = true; }, () => { cleaned = true; });
  await started;
  controller.abort();
  const closing = Promise.resolve(f.cleanups[0]!());
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(cleaned, false);
  complete(new TextEncoder().encode("<p>late</p>"));
  await assert.rejects(() => running, error => error === controller.signal.reason);
  await Promise.all([ended, closing]);
  assert.equal(cleaned, true);
  await assert.rejects(statFusePath(f.files, "/vfs/out"), { code: "ENOENT" });
  assert.equal(f.output.length, 0);
});

test("help and version flags return informational output without reading or writing files", async () => {
  for (const flag of ["--help", "-h", "--version", "-V"]) {
    const cli = await fixture(["-f", "missing", "-o", "untouched", flag]);
    const context = { ...cli.context, stdin: { [Symbol.asyncIterator]() { throw new Error("Must not read stdin"); } } };
    const result = await createHtmlqCommand().execute(context);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(cli.errors, []);
    await assert.rejects(statFusePath(cli.files, "/vfs/untouched"), { code: "ENOENT" });
    if (flag === "--help" || flag === "-h") {
      assert.ok(cli.text().includes("Usage: htmlq [OPTIONS] [SELECTOR]"));
      assert.ok(cli.text().includes("--version"));
    } else {
      assert.equal(cli.text(), "htmlq 0.5.0 (safe-bash virtual implementation)\n");
    }
    const sdk = await fixture([]);
    assert.equal((await htmlq(sdk.context, { [flag === "--help" || flag === "-h" ? "help" : "version"]: true })).exitCode, 0);
    assert.equal(sdk.text(), cli.text());
  }
});

test("retaining sinks preserve htmlq output across batch reuse", async () => {
  const values = Array.from({ length: 2500 }, (_, i) => `value-${i}`);
  const f = await fixture(["-t", "p"], values.map(value => `<p>${value}</p>`).join(""));
  const chunks: Uint8Array[] = [];
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/vfs");
  const result = await createHtmlqCommand().execute({ ...f.context, fs, stdout: { async write(bytes) { chunks.push(bytes); } } });
  assert.equal(result.exitCode, 0);
  assert.equal(chunks.map(bytes => new TextDecoder().decode(bytes)).join(""), values.join("\n") + "\n");
});

test("explicit files read VFS input in CLI and SDK argv", async () => {
  for (const argv of [["p", "--text", "-f", "in"], ["p", "--text", "-f", "/vfs/in"], ["p", "--attribute", "data-id", "-f", "in"]]) {
    const cli = await fixture(argv, '<p data-id="42">File</p>'), sdk = await fixture([], '<p data-id="42">File</p>');
    const stdin = { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> { throw new Error("must read file"); } };
    assert.equal((await createHtmlqCommand().execute({ ...cli.context, stdin })).exitCode, 0);
    assert.equal((await htmlq({ ...sdk.context, stdin }, { argv })).exitCode, 0);
    assert.equal(cli.text(), argv.includes("--attribute") ? "42\n" : "File\n");
    assert.equal(sdk.text(), cli.text());
    await Promise.all([...cli.cleanups, ...sdk.cleanups].map(fn => fn()));
  }
});

test("native aliases and selector operands agree across CLI and SDK argv", async () => {
  const cases: readonly (readonly [readonly string[], string, string])[] = [
    ...["-a", "--attribute", "--attributes"].map(flag =>
      [["a", flag, "href"], '<a href="/x"> link </a>', "/x\n"] as const),
    ...["-w", "-i", "--ignore-whitespace"].map(flag =>
      [["-t", flag, "div"], "<div> <b>hello</b> </div>", "hello\n\n"] as const),
    [["-tw", "div"], "<div> <b>hello</b> </div>", "hello\n\n"],
    [["a", "--attribute=href"], '<a href="/x">link</a>', "/x\n"],
    [["-t", "h1", "h2"], "<h1>One</h1><h2>Two</h2>", "One\nTwo\n"],
    [["-t", "--", ".subtitle", ".title", ".title"],
      '<h1 class="title">One</h1><h2 class="subtitle">Two</h2>', "One\nTwo\n"]
  ];
  for (const [argv, input, expected] of cases) {
    const cli = await fixture(argv, input), sdk = await fixture([], input);
    assert.equal((await createHtmlqCommand().execute(cli.context)).exitCode, 0);
    assert.equal((await htmlq(sdk.context, { argv })).exitCode, 0);
    assert.equal(cli.text(), expected);
    assert.equal(sdk.text(), expected);
    assert.deepEqual(cli.errors, []);
    assert.deepEqual(sdk.errors, []);
    await Promise.all([...cli.cleanups, ...sdk.cleanups].map(fn => fn()));
  }
});

function retainedFixture(core: CommandContext["fs"], load: (path: string, options: { signal: AbortSignal; maxBytes: number }) => Promise<Uint8Array>): Pick<CommandContext["fs"], "openSnapshot" | "read" | "release"> {
  const handles = new Map<Awaited<ReturnType<typeof core.open>>, { signal: AbortSignal; data?: Uint8Array }>();
  return {
    async openSnapshot(...args) {
      const handle = await core.openSnapshot!(...args);
      handles.set(handle, { signal: args[1]!.signal! });
      return handle;
    },
    async read(ino, handle, position, maximum, options) {
      const retained = handles.get(handle);
      if (!retained) return core.read(ino, handle, position, maximum, options);
      retained.data ??= await load("/vfs/in", { signal: retained.signal, maxBytes: maximum });
      return retained.data.slice(Number(position), Number(position) + maximum);
    },
    async release(ino, handle) { handles.delete(handle); await core.release(ino, handle); }
  };
}

for (const [argv, diagnostic, exitCode] of [
  [["--unknown"], "htmlq: E_ARGUMENT: Unknown option --unknown\n", 2],
  [["-a"], "htmlq: E_ARGUMENT: Missing value for -a\n", 2],
  [["-tt"], "htmlq: E_ARGUMENT: Repeated option -t\n", 2],
  [["[", "-f", "in", "-o", "in"], 'htmlq: E_SELECTOR: Invalid or unsupported CSS selector "[" at offset 1\n', 1]
] as const) {
  test(`CLI diagnostics retain the cause and operand: ${argv.join(" ")}`, async () => {
    const f = await fixture(argv);
    const before = await readFuseFile(f.files, "/vfs/in");
    const result = await createHtmlqCommand().execute(f.context);
    assert.equal(result.exitCode, exitCode);
    assert.equal(f.text(), "");
    assert.equal(Buffer.concat(f.errors).toString(), diagnostic);
    assert.deepEqual(await readFuseFile(f.files, "/vfs/in"), before);
  });
}

for (const argv of [["-f", "missing", "-o", "in"], ["-f", "in", "-o", "missing/out"]]) {
  test(`CLI filesystem diagnostics retain the cause and operand: ${argv.join(" ")}`, async () => {
    const f = await fixture(argv);
    const before = await readFuseFile(f.files, "/vfs/in");
    const result = await createHtmlqCommand().execute(f.context);
    assert.equal(result.exitCode, 1);
    assert.equal(f.text(), "");
    const diagnostic = Buffer.concat(f.errors).toString();
    assert.ok(diagnostic.includes("ENOENT: no such file or directory"), diagnostic);
    assert.ok(diagnostic.includes("missing"), diagnostic);
    assert.deepEqual(await readFuseFile(f.files, "/vfs/in"), before);
    await assert.rejects(statFusePath(f.files, "/vfs/missing"), { code: "ENOENT" });
  });
}

test("CLI diagnostic quotas count UTF-8 bytes and never replace the original error", async () => {
  const diagnostic = "htmlq: E_ARGUMENT: Unknown option --未知\n";
  const byteLength = Buffer.byteLength(diagnostic);
  for (const outputBytes of [byteLength - 1, byteLength]) {
    const f = await fixture(["--未知"]);
    const result = await htmlq(f.context, { limits: { outputBytes } });
    assert.equal(result.exitCode, 2);
    assert.equal(result.error?.code, "E_ARGUMENT");
    assert.equal(result.error?.message, "Unknown option --未知");
    assert.equal(f.text(), "");
    assert.equal(Buffer.concat(f.errors).toString(), outputBytes < byteLength ? "" : diagnostic);
    assert.equal(result.accounting.outputBytes, outputBytes < byteLength ? 0 : byteLength);
  }
});
