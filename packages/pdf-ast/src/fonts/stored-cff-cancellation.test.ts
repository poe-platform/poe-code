import { expect, it, vi } from "vitest";
import type { PdfPathSegment } from "../ast.js";
import { Type2Compiled } from "../vendor/pdfjs-fonts.mjs";
import { createStoredCffRenderer } from "./stored-cff-renderer.js";
import { FontProgramStore } from "./stored-program.js";

function programStorage(programs: Uint8Array[], backed: boolean, signal?: AbortSignal) {
  const data = new Uint8Array(16384);
  let end = 0;
  const storage = {
    allocate: vi.fn((length: number) => {
      const at = end;
      end += length;
      return at;
    }),
    read: vi.fn(async (at: number, length: number) => data.slice(at, at + length)),
    write: vi.fn(async (at: number, bytes: Uint8Array) => { data.set(bytes, at); })
  };
  const code = programs.map(bytes => {
    if (!backed) return bytes;
    const at = storage.allocate(bytes.length);
    data.set(bytes, at);
    return new FontProgramStore(
      { storage, position: at, byteLength: bytes.length }, signal ? { signal } : {}
    ).range();
  });
  return { storage, code };
}

it.each([false, true])("cancels compact CFF subroutine expansion and closes its compiler (backed=%s)", async backed => {
  const subrs = Array.from({ length: 3 }, (_, level) => {
    const subr = new Uint8Array(301);
    for (let i = 0; i < 150; i++) subr.set([33 + level, 10], i * 2);
    subr[300] = 11;
    return subr;
  });
  subrs.push(Uint8Array.of(11));
  const controller = new AbortController(), reason = new Error("cancel CFF expansion");
  const { storage, code: [glyph, ...routines] } = programStorage(
    [Uint8Array.of(139, 139, 21, 32, 10, 14), ...subrs], backed, controller.signal
  );
  const native = new Type2Compiled({ glyphs: [], subrs: routines }, [], [1, 0, 0, 1, 0, 0]);
  const compiler = vi.spyOn(native, "glyphCommands");
  const iterator = createStoredCffRenderer(native, async () => glyph, storage, { signal: controller.signal })(0);
  expect(await iterator.next()).toEqual({ done: false, value: { kind: "move", x: 0, y: 0 } });
  const steps = compiler.mock.results[0]!.value;
  const close = vi.spyOn(steps, "return");
  const start = performance.now();
  const timer = setTimeout(() => controller.abort(reason), 10);
  try {
    await expect(iterator.next()).rejects.toBe(reason);
    expect(performance.now() - start).toBeLessThan(500);
    expect(close).toHaveBeenCalledOnce();
    expect(steps.next().done).toBe(true);
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
    expect(storage.allocate.mock.calls.reduce((total, [bytes]) => total + bytes, 0)).toBeLessThan(8192);
    expect(storage.write).not.toHaveBeenCalled();
    if (!backed) expect(storage.read).not.toHaveBeenCalled();
  } finally {
    clearTimeout(timer);
    await iterator.return(undefined);
  }
});

it.each([false, true])("preserves subroutine outlines and font errors (backed=%s)", async backed => {
  const { storage, code: [glyph, subr, invalid] } = programStorage([
    Uint8Array.of(139, 139, 21, 32, 10, 32, 29, 14),
    Uint8Array.of(140, 139, 5, 11),
    Uint8Array.of(139, 139, 21, 12, 255)
  ], backed);
  const native = new Type2Compiled({ glyphs: [], subrs: [subr], gsubrs: [subr] }, [], [1, 0, 0, 1, 0, 0]);
  const render = createStoredCffRenderer(native, async gid => gid === 0 ? glyph : invalid, storage);
  const expected = [
    { kind: "move", x: 0, y: 0 }, { kind: "line", x: 1, y: 0 },
    { kind: "line", x: 2, y: 0 }, { kind: "close" }
  ];
  for (let i = 0; i < 2; i++) {
    const path: PdfPathSegment[] = [];
    for await (const segment of render(0)) path.push(segment);
    expect(path).toEqual(expected);
    const broken = render(1);
    expect((await broken.next()).value).toEqual(expected[0]);
    await expect(broken.next()).rejects.toThrow("unknown operator: 12 255");
    expect((await broken.next()).done).toBe(true);
  }
});
