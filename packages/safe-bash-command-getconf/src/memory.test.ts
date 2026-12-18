import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createGetconfCommand } from "./index.js";

function invocation(): CommandContext {
  return {
    command: "getconf", args: createCommandArguments(["-a"]).args, cwd: "/", env: {},
    signal: new AbortController().signal,
    get fs(): never { return assert.fail("listing must not access the filesystem"); },
    get stdin(): never { return assert.fail("listing must not read stdin"); },
    stdout: { async write() { assert.fail("denied admission must not write"); } },
    stderr: { async write() { assert.fail("memory failures must propagate"); } },
  };
}

test("getconf admits list storage before formatting or output", async (t) => {
  const reason = new Error("memory denied");
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const encodeInto = t.mock.method(TextEncoder.prototype, "encodeInto");
  const padEnd = t.mock.method(String.prototype, "padEnd");
  let reserves = 0;
  const context = Object.assign(invocation(), {
    memoryBudget: { reserve() { reserves++; throw reason; } },
  });
  await assert.rejects(async () => createGetconfCommand({ variables: { AUDIT: "abc" } }).execute(context),
    error => error === reason);
  assert.equal(reserves, 1);
  assert.equal(encode.mock.callCount(), 0);
  assert.equal(encodeInto.mock.callCount(), 0);
  assert.equal(padEnd.mock.callCount(), 0);
});

for (const outcome of ["success", "failure", "cancel"] as const) {
  test(`getconf retires admitted UTF-8 list storage on ${outcome}`, async (t) => {
    const controller = new AbortController();
    const reason = new Error(outcome);
    let fail!: (reason: unknown) => void;
    let start!: () => void;
    const pending = new Promise<void>((_resolve, reject) => { fail = reject; });
    const started = new Promise<void>(resolve => { start = resolve; });
    const reservations: { bytes: number; releases: number }[] = [];
    let live = 0;
    let output = "";
    let writes = 0;
    const name = "AUDIT😀";
    const value = "é\n漢😀\ud800";
    const expected = `${name.padEnd(35, " ")}${value}\n`;
    const expectedBytes = new TextEncoder().encode(expected);
    const encodeInto = TextEncoder.prototype.encodeInto;
    let encoded = 0;
    t.mock.method(TextEncoder.prototype, "encodeInto", function (this: TextEncoder, text: string, bytes: Uint8Array) {
      assert.ok(live >= bytes.byteLength, "output must already be admitted before encoding");
      encoded++;
      return encodeInto.call(this, text, bytes);
    });
    const context = Object.assign(invocation(), {
      signal: controller.signal,
      memoryBudget: { reserve(bytes: number) {
        const reservation = { bytes, releases: 0 };
        reservations.push(reservation);
        live += bytes;
        return () => { assert.equal(reservation.releases++, 0); live -= bytes; };
      } },
      stdout: { async write(bytes: Uint8Array) {
        writes++;
        assert.ok(live >= bytes.byteLength);
        const text = new TextDecoder().decode(bytes);
        output += text;
        if (text.startsWith(name)) {
          assert.deepEqual(bytes, expectedBytes);
          start();
          if (outcome === "failure") throw reason;
          if (outcome === "cancel") await pending;
        }
      } },
    });
    const execution = Promise.resolve(createGetconfCommand({ variables: { [name]: value, NUMBER: -0.0000010000000000000002 } }).execute(context));
    if (outcome === "success") {
      assert.deepEqual(await execution, { exitCode: 0 });
      assert.ok(output.includes(new TextDecoder().decode(expectedBytes)));
      assert.ok(output.endsWith("NUMBER                             -0.0000010000000000000002\n"));
    } else {
      const rejected = assert.rejects(execution, error => error === reason);
      await started;
      if (outcome === "cancel") controller.abort(reason);
      await rejected;
    }
    assert.ok(encoded > 0);
    assert.ok(writes > 0);
    assert.equal(live, 0);
    assert.ok(reservations.every(reservation => reservation.releases === 1));
    // A sink finishing after cancellation must not retire the same storage twice.
    fail(new Error("late writer failure"));
    if (outcome !== "cancel") await pending.catch(() => {});
    await Promise.resolve();
    assert.ok(reservations.every(reservation => reservation.releases === 1));
  });
}

test("getconf releases the table when output admission fails", async () => {
  const reason = new Error("output denied");
  let reserves = 0;
  let releases = 0;
  const context = Object.assign(invocation(), {
    memoryBudget: { reserve() {
      if (++reserves === 2) throw reason;
      return () => { releases++; };
    } },
  });
  await assert.rejects(async () => createGetconfCommand().execute(context), error => error === reason);
  assert.equal(reserves, 2);
  assert.equal(releases, 1);
});

test("getconf borrows configured strings and admits only each row's owned bytes", async () => {
  const charges: number[][] = [];
  for (const value of ["a", "é\n漢😀".repeat(64)]) {
    const reservations: number[] = [];
    charges.push(reservations);
    const context = Object.assign(invocation(), {
      memoryBudget: { reserve(bytes: number) { reservations.push(bytes); return () => {}; } },
      stdout: { async write() {} },
    });
    assert.deepEqual(await createGetconfCommand({ variables: { AUDIT: value } }).execute(context), { exitCode: 0 });
  }
  assert.deepEqual(charges[0]!.slice(0, -1), charges[1]!.slice(0, -1));
  assert.equal(charges[1]!.at(-1)! - charges[0]!.at(-1)!, new TextEncoder().encode("é\n漢😀".repeat(64)).length - 1);
});

test("getconf admits the table before reading configured values", async () => {
  for (const denied of [false, true]) {
    const reason = new Error("table denied");
    let live = 0;
    let reads = 0;
    const context = Object.assign(invocation(), {
      memoryBudget: { reserve(bytes: number) {
        if (denied) throw reason;
        live += bytes;
        return () => { live -= bytes; };
      } },
      stdout: { async write() {} },
    });
    const execution = Promise.resolve(createGetconfCommand({ variables: {
      get AUDIT() { assert.ok(live > 0); reads++; return "abc"; },
    } }).execute(context));
    if (denied) await assert.rejects(execution, error => error === reason);
    else assert.deepEqual(await execution, { exitCode: 0 });
    assert.equal(reads, denied ? 0 : 1);
    assert.equal(live, 0);
  }
});
