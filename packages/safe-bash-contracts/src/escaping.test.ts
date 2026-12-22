import assert from "node:assert/strict";
import test from "node:test";
import { escapeText, quoteShellOperand, writeDiagnostic } from "./escaping.js";

test("display escaping does not allocate encoder buffers for ASCII", t => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const value = "history message".repeat(2048) + "\n\0\b\t\v\f\r\\\x1b\x7f";
  assert.equal(escapeText(value, "display"), "history message".repeat(2048) + "\\n\\000\\b\\t\\v\\f\\r\\\\\\033\\177");
  assert.equal(encode.mock.callCount(), 0);
});

test("escaping preserves output and per-fragment budgets across batches", () => {
  for (const mode of ["display", "diagnostic"] as const) {
    for (const length of [1023, 1024, 1025, 2048]) {
      const sizes: number[] = [];
      const prefix = "x".repeat(length);
      const result = escapeText(prefix + "é🙂\ud800\udc00\ud800\n\\\u009b", mode, bytes => sizes.push(bytes));
      const suffix = mode === "display"
        ? "\\303\\251\\360\\237\\231\\202\\360\\220\\200\\200\\357\\277\\275\\n\\\\\\302\\233"
        : "é🙂\ud800\udc00\ud800\n\\\\302\\233";
      assert.equal(result, prefix + suffix);
      assert.deepEqual(sizes.slice(0, length), Array.from({ length }, (_, index) => index + 1));
      assert.deepEqual(sizes.slice(length).map(bytes => bytes - length), mode === "display"
        ? [4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 54, 56, 60, 64]
        : [2, 6, 10, 13, 14, 15, 19, 23]);
    }
  }
});

test("output limits stop at the rejected fragment around batch boundaries", () => {
  const reason = new Error("output limit");
  for (const mode of ["display", "diagnostic"] as const) {
    for (const limit of [1023, 1024, 1025]) {
      const sizes: number[] = [];
      assert.throws(() => escapeText("x".repeat(1024) + "\0tail", mode, bytes => {
        sizes.push(bytes);
        if (bytes > limit) throw reason;
      }), error => error === reason);
      assert.equal(sizes.at(-1), limit === 1023 ? 1024 : 1028);
      assert.equal(sizes.length, limit === 1023 ? 1024 : 1025);
    }
  }
});

test("clean strings keep a single output budget callback", () => {
  for (const value of ["", "clean history".repeat(2048)]) {
    const sizes: number[] = [];
    assert.equal(escapeText(value, "display", bytes => sizes.push(bytes)), value);
    assert.deepEqual(sizes, [value.length]);
  }
});

test("diagnostic writes stop when the sink aborts", async () => {
  const controller = new AbortController(), reason = new Error("sink aborted");
  const chunks: Uint8Array[] = [];
  await assert.rejects(writeDiagnostic({ async write(bytes) {
    chunks.push(bytes.slice());
    controller.abort(reason);
  } }, "x".repeat(16383) + "\0tail", controller.signal), error => error === reason);
  assert.deepEqual(chunks.map(bytes => bytes.byteLength), [16383]);
  assert.equal(new TextDecoder().decode(chunks[0]), "x".repeat(16383));
  await assert.rejects(writeDiagnostic({ async write() { assert.fail("aborted sink called"); } }, "text", controller.signal), error => error === reason);
});

test("diagnostic escaping preserves UTF-8 budgets without Node Buffer", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  Object.defineProperty(globalThis, "Buffer", { configurable: true, writable: true, value: undefined });
  try {
    const sizes: number[] = [];
    assert.equal(escapeText("é🙂\u009b\ud800\n", "diagnostic", bytes => { sizes.push(bytes); }), "é🙂\\302\\233\ud800\n");
    assert.deepEqual(sizes, [2, 6, 10, 14, 17, 18]);
    const chunks: Uint8Array[] = [];
    await writeDiagnostic({ async write(bytes) { chunks.push(bytes.slice()); } }, "🙂".repeat(4096) + "é\u001b\n");
    assert.deepEqual(chunks.map(bytes => bytes.byteLength), [16384, 7]);
    const decoder = new TextDecoder();
    assert.equal(chunks.map(bytes => decoder.decode(bytes)).join(""), "🙂".repeat(4096) + "é\\033\n");
  } finally {
    Object.defineProperty(globalThis, "Buffer", descriptor);
  }
});

test("shell operand quoting preserves its C-locale default and supports UTF-8", () => {
  for (const [value, c, utf8] of [
    ["é", "''$'\\303\\251'", "'é'"],
    ["café menu", "'caf'$'\\303\\251'' menu'", "'café menu'"],
    ["é\n", "''$'\\303\\251\\n'", "'é'$'\\n'"],
    ["é\u007f\u009b", "''$'\\303\\251\\177\\302\\233'", "'é'$'\\177\\302\\233'"],
    ["x\u2028y", "'x'$'\\342\\200\\250''y'", "'x'$'\\342\\200\\250''y'"],
    ["x\u2029y", "'x'$'\\342\\200\\251''y'", "'x'$'\\342\\200\\251''y'"],
    ["x\u0378y", "'x'$'\\315\\270''y'", "'x'$'\\315\\270''y'"],
    ["x'\u2028y", "'x'\\'''$'\\342\\200\\250''y'", "'x'\\'''$'\\342\\200\\250''y'"],
    ["can't", `"can't"`, `"can't"`],
    ["é'$", "''$'\\303\\251'\\''$'", "'é'\\''$'"],
  ]) {
    assert.equal(quoteShellOperand(value!), c);
    assert.equal(quoteShellOperand(value!, true), utf8);
  }
});

test("printable shell operands do not expand into individual characters", t => {
  const descriptor = Object.getOwnPropertyDescriptor(String.prototype, Symbol.iterator)!;
  const iterator = t.mock.fn(String.prototype[Symbol.iterator]);
  Object.defineProperty(String.prototype, Symbol.iterator, { ...descriptor, value: iterator });
  t.after(() => Object.defineProperty(String.prototype, Symbol.iterator, descriptor));
  for (const utf8 of [false, true]) {
    for (const value of ["", "file name".repeat(2048), "$`\\\"", "can't".repeat(2048)]) {
      assert.equal(quoteShellOperand(value, utf8), value.includes("'") ? `"${value}"` : `'${value}'`);
    }
  }
  for (const value of ["é🙂".repeat(2048), "é🙂'".repeat(2048)]) {
    assert.equal(quoteShellOperand(value, true), value.includes("'") ? `"${value}"` : `'${value}'`);
  }
  assert.equal(iterator.mock.callCount(), 0);
});

test("shell operand quote transitions survive escaped fragment batch boundaries", () => {
  for (const length of [1021, 1022, 1023, 1024, 1025, 2048]) {
    const prefix = "x".repeat(length);
    for (const [value, c, utf8] of [
      ["é'\n$", "'$'\\303\\251'\\'''$'\\n''$'", "é'\\'''$'\\n''$'"],
      ["🙂\ud800\n", "'$'\\360\\237\\231\\202\\357\\277\\275\\n'", "🙂\ud800'$'\\n'"],
      ["\n'\t'", "'$'\\n'\\'''$'\\t'\\'''", "'$'\\n'\\'''$'\\t'\\'''"],
    ]) {
      assert.equal(quoteShellOperand(prefix + value), "'" + prefix + c);
      assert.equal(quoteShellOperand(prefix + value, true), "'" + prefix + utf8);
    }
    const value = "é".repeat(length);
    assert.equal(quoteShellOperand(value + "'x"), "''$'" + "\\303\\251".repeat(length) + "'\\''x'");
    assert.equal(quoteShellOperand(value + "'x", true), `"${value}'x"`);
  }
});
