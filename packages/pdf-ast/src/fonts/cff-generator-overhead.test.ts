import { expect, it, vi } from "vitest";
import { DrawOPS, Type2Compiled } from "../vendor/pdfjs-fonts.mjs";
import { StoredFontOperands } from "./stored-operands.js";

it("drains resident CFF operands without per-number generator resumes", () => {
  const code = new Uint8Array(65);
  code.set([139, 139, 21]);
  code.fill(140, 3, 63);
  code.set([5, 14], 63);
  const renderer = new Type2Compiled({ glyphs: [code] }, [], [1, 0, 0, 1, 0, 0]);
  const stack = new StoredFontOperands({
    allocate: () => 0,
    read: async () => { throw Error("unexpected operand read"); },
    write: async () => { throw Error("unexpected operand spill"); }
  });
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})()));
  const next = vi.spyOn(prototype, "next");
  let resumes: number;
  const output: number[] = [];
  try {
    for (const chunk of renderer.glyphCommands(code, 0, undefined, () => stack)) {
      if (chunk instanceof Promise) throw Error("unexpected resident suspension");
      output.push(...Array.from(chunk));
    }
    resumes = next.mock.calls.length;
  } finally {
    next.mockRestore();
  }
  expect(output).toEqual([
    DrawOPS.moveTo, 0, 0,
    ...Array.from({ length: 30 }, (_, i) => [DrawOPS.lineTo, i + 1, i + 1]).flat(),
    DrawOPS.closePath
  ]);
  // The iterator may relay commands through parser frames, but operand count
  // must not create a second chain of iterators between emitted commands.
  expect(resumes).toBeLessThan(150);
});

it.each([false, true])("preserves every CFF drawing operator across immediate and Promise reads (mixed=%s)", async mixed => {
  const programs = [
    [1, 1, 4], [2, 1, 5], [3, 1, 6], [3, 1, 7], [6, 1, 8],
    [7, 12, 34], [13, 12, 35], [9, 12, 36], [11, 12, 37],
    [2, 1, 21], [1, 1, 22], [8, 1, 24], [8, 1, 25],
    [5, 1, 26], [5, 1, 27], [9, 1, 30], [9, 1, 31]
  ].map(([count, prefix, operator]) => Uint8Array.from([
    139, 139, 21, ...Array.from({ length: count! }, (_, i) => 140 + i),
    ...(prefix === 12 ? [12] : []), operator!, 14
  ]));
  programs.push(Uint8Array.of(139, 139, 21, 28, 0, 12, 255, 0, 0, 128, 0, 5, 14));
  programs.push(Uint8Array.of(139, 139, 21, 247, 2, 251, 2, 5, 32, 10, 32, 29, 14));
  const subr = Uint8Array.of(140, 141, 5, 11);
  for (const code of programs) {
    const native = new Type2Compiled({ glyphs: [code], subrs: [subr], gsubrs: [subr] }, [], [0.003, 0, 0, 0.007, 2, 3]);
    const expected = Array.from(native.compileGlyph(code, 0));
    let calls = 0;
    const pending = <T>(value: T): T | Promise<T> => mixed && ++calls % 2 ? value : Promise.resolve(value);
    const values: number[] = [];
    const view = new DataView(code.buffer);
    const steps = native.glyphCommands({
      length: code.length,
      byte: at => pending(code[at]),
      int: async (at, bytes) => bytes === 2 ? view.getInt16(at) : view.getInt32(at)
    }, 0, undefined, () => ({
      get length() { return values.length; },
      set length(value) { values.length = value; },
      push: value => { values.push(value); return pending(undefined); },
      pop: () => pending(values.pop()),
      shift: () => pending(values.shift())
    }));
    const actual: number[] = [];
    let step = steps.next();
    while (!step.done) {
      if (step.value instanceof Promise) step = steps.next(await step.value);
      else { actual.push(...Array.from(step.value)); step = steps.next(); }
    }
    expect(actual).toEqual(expected);
  }
});

it.each(["throw", "return"] as const)("closes a CFF compiler on consumer %s during an operand read", method => {
  const code = Uint8Array.of(139, 139, 21, 140, 141, 5, 14);
  const native = new Type2Compiled({ glyphs: [code] }, [], [1, 0, 0, 1, 0, 0]);
  const write = vi.fn(() => Promise.resolve());
  const steps = native.glyphCommands(code, 0, undefined, () => ({
    length: 0, push: write, pop: () => undefined, shift: () => undefined
  }));
  expect(steps.next().value).toBeInstanceOf(Promise);
  const reason = new Error("stop font read");
  if (method === "throw") expect(() => steps.throw(reason)).toThrow(reason);
  else expect(steps.return()).toEqual({ done: true, value: undefined });
  expect(steps.next()).toEqual({ done: true, value: undefined });
  expect(write).toHaveBeenCalledOnce();
});
