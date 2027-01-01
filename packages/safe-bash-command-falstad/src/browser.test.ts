import { expect, test, vi } from "vitest";
import { mountCircuit } from "./browser.js";

// Only the DOM capabilities used by the preview. Real SVG/browser rendering is
// exercised separately by the visual acceptance plan.
function host() {
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  const window = {
    requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => { frames.set(++next, callback); return next; }),
    cancelAnimationFrame: vi.fn((id: number) => { frames.delete(id); })
  };
  const document = Object.assign(new EventTarget(), {
    hidden: false, defaultView: window,
    createElement() { return Object.assign(new EventTarget(), { innerHTML: "", textContent: "", style: {}, firstElementChild: { style: {} }, setAttribute: vi.fn(), append: vi.fn(), remove: vi.fn() }); }
  });
  const container = { ownerDocument: document, append: vi.fn() };
  return { document, window, frames, append: container.append, container: container as unknown as HTMLElement };
}
const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\ng 100 0 100 16 0";

test("paused mounting, hidden play, visible resume and disposal own their frame scheduling", () => {
  const h = host(), preview = mountCircuit(h.container, source, { paused: true });
  expect(h.frames.size).toBe(0);
  h.document.hidden = true;
  preview.play();
  expect(h.frames.size).toBe(0);
  h.document.hidden = false; h.document.dispatchEvent(new Event("visibilitychange"));
  expect(h.frames.size).toBe(1);
  preview.play();
  expect(h.frames.size).toBe(1);
  preview.pause();
  expect(h.frames.size).toBe(0);
  preview.play(); preview.dispose(); preview.dispose();
  expect(h.frames.size).toBe(0);
  preview.play(); h.document.dispatchEvent(new Event("visibilitychange"));
  expect(h.frames.size).toBe(0);
});

test("invalid source fails without mounting or scheduling", () => {
  const h = host();
  expect(() => mountCircuit(h.container, "bad source")).toThrow("unsupported element");
  expect(h.container.append).not.toHaveBeenCalled();
  expect(h.frames.size).toBe(0);
});

test("live preview applies its injected drawing style on mount and every frame", () => {
  const h = host();
  const styleSvg = vi.fn((svg: string) => svg + "<!-- styled -->");
  const preview = mountCircuit(h.container, source, { drawingStyle: Object.freeze({ styleSvg }) });
  const drawing = h.append.mock.calls[0]![0] as unknown as HTMLElement;
  expect(styleSvg).toHaveBeenCalledTimes(1);
  expect(drawing.innerHTML).toBe(styleSvg.mock.calls[0]![0] + "<!-- styled -->");
  const [id, tick] = h.frames.entries().next().value!;
  h.frames.delete(id);
  tick(16);
  expect(styleSvg).toHaveBeenCalledTimes(2);
  expect(drawing.innerHTML).toBe(styleSvg.mock.calls[1]![0] + "<!-- styled -->");
  preview.dispose();
});
