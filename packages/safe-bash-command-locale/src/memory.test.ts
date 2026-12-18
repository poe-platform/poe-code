import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createLocaleCommand, type LocaleCommandsOptions } from "./index.js";

function fixture(args: string[], overrides: Partial<CommandContext> = {}) {
  const chunks: Uint8Array[] = [];
  const context: CommandContext = {
    command: "locale", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(chunk) { chunks.push(chunk); } },
    stderr: { async write() {} }, signal: new AbortController().signal,
    ...overrides,
  };
  return { context, text: () => Buffer.concat(chunks).toString("utf8") };
}

for (const args of [["-ck", "LC_TIME", "LC_TIME"], [], ["-a"], ["-av"], ["-m"]]) {
  test(`locale admits output before publishing ${JSON.stringify(args)}`, async () => {
    const reason = new Error("no memory");
    let writes = 0;
    const { context } = fixture(args, {
      memoryBudget: { reserve() { throw reason; } },
      stdout: { async write() { writes++; } },
    });
    await assert.rejects(async () => createLocaleCommand().execute(context), error => error === reason);
    assert.equal(writes, 0);
  });
}

for (const kind of ["categories", "locales", "verbose", "charmaps", "environment"] as const) {
  test(`locale streams ${kind} within a fixed live-memory budget`, async () => {
    const name = "x".repeat(1023) + "😀\\\"$`é".repeat(300);
    const options: LocaleCommandsOptions = { locales: ["C.UTF-8", name, name], charmaps: [name, name] };
    const args = kind === "categories" ? ["-ck", ...Array<string>(20).fill("LC_TIME")]
      : kind === "locales" ? ["-a"] : kind === "verbose" ? ["-av"] : kind === "charmaps" ? ["-m"] : [];
    const env = kind === "environment" ? { LANG: name } : {};
    const expected = fixture(args, { env });
    await createLocaleCommand(options).execute(expected.context);
    let live = 0;
    let peak = 0;
    let reservations = 0;
    const actual = fixture(args, {
      env,
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes > 0);
        assert.ok(live + bytes <= 8192, `live staging: ${live + bytes}`);
        live += bytes;
        peak = Math.max(peak, live);
        reservations++;
        return () => { live -= bytes; assert.ok(live >= 0); };
      } },
    });
    await createLocaleCommand(options).execute(actual.context);
    assert.equal(actual.text(), expected.text());
    assert.ok(reservations > 0);
    assert.ok(Buffer.byteLength(actual.text()) > peak);
    assert.equal(live, 0);
  });
}

for (const outcome of ["success", "failure", "abort"] as const) {
  test(`locale retains pending output and retires it after ${outcome}`, async () => {
    const controller = new AbortController();
    const reason = new Error(outcome);
    let live = 0;
    let writes = 0;
    let start!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    let finish!: () => void;
    let fail!: (reason: unknown) => void;
    const pending = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    const { context } = fixture(["-ck", "LC_TIME", "LC_TIME"], {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      stdout: { write(chunk) {
        writes++;
        assert.ok(live >= chunk.byteLength);
        start();
        return pending;
      } },
    });
    const execution = createLocaleCommand().execute(context);
    const checked = outcome === "success" ? execution : assert.rejects(async () => execution, error => error === reason);
    await started;
    assert.ok(live > 0);
    assert.equal(writes, 1);
    if (outcome === "abort") {
      controller.abort(reason);
      await checked;
      assert.ok(live > 0, "pending sink still owns admitted bytes");
    }
    if (outcome === "failure") fail(reason);
    else finish();
    await checked;
    await Promise.resolve();
    assert.equal(live, 0);
    if (outcome !== "success") assert.equal(writes, 1);
  });
}

test("locale preserves Unicode and escaping across output boundaries", async () => {
  const value = "x".repeat(1023) + "😀\ud800$\udc00\"\\";
  const listing = fixture(["-m"]);
  await createLocaleCommand({ charmaps: [value, value] }).execute(listing.context);
  assert.equal(listing.text(), Buffer.from(`${value}\n${value}\n`).toString("utf8"));
  const report = fixture([], { env: { LANG: value } });
  await createLocaleCommand().execute(report.context);
  assert.ok(report.text().startsWith("LANG=" + "x".repeat(1023) + '😀�\\$�\\"\\\\\n'));
  assert.ok(report.text().includes('LC_TIME="' + "x".repeat(1023) + '😀�\\$�\\"\\\\"\n'));
});

test("locale releases earlier admissions when a later reservation fails", async () => {
  const reason = new Error("budget exhausted");
  for (const failAt of [2, 3, 4]) {
    let live = 0;
    let calls = 0;
    const { context } = fixture(["-m"], {
      memoryBudget: { reserve(bytes) {
        if (++calls === failAt) throw reason;
        live += bytes;
        return () => { live -= bytes; };
      } },
    });
    await assert.rejects(async () => createLocaleCommand({ charmaps: ["x".repeat(8000)] }).execute(context), error => error === reason);
    assert.equal(live, 0);
  }
});

test("locale releases staging on a synchronous sink failure", async () => {
  const reason = new Error("sink failed");
  let live = 0;
  const { context } = fixture(["-m"], {
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    stdout: { write() { throw reason; } },
  });
  await assert.rejects(async () => createLocaleCommand().execute(context), error => error === reason);
  assert.equal(live, 0);
});

test("locale applies switches after operands and honors the option terminator", async () => {
  const selected = fixture(["charmap", "-ck", "--", "decimal_point"]);
  await createLocaleCommand().execute(selected.context);
  assert.equal(selected.text(), 'LC_CTYPE\ncharmap="UTF-8"\nLC_NUMERIC\ndecimal_point="."\n');
  const unknown = fixture(["charmap", "--", "-a"]);
  assert.equal((await createLocaleCommand().execute(unknown.context)).exitCode, 1);
  assert.equal(unknown.text(), "UTF-8\n");
});
