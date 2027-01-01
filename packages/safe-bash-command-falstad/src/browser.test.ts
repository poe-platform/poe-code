import { expect, test, vi } from "vitest";
import { CircuitSimulation, mountCircuit, parseCircuit, renderCircuit } from "./browser.js";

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

test("live preview applies its injected drawing style on mount and first frame", () => {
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

test("redraws at 20 Hz while preserving all simulation batches and flushing on pause", () => {
  const h = host(), styleSvg = vi.fn((svg: string) => svg);
  const input = source.replace("0 0 40", "0 1 40") + "\no 0 16 0 4099 10 0.01 0 2 0 3";
  const preview = mountCircuit(h.container, input, { drawingStyle: { styleSvg } });
  const circuit = parseCircuit(input), reference = new CircuitSimulation(circuit);
  reference.step();
  for (const time of [0, 16, 33, 50, 66]) {
    const [id, tick] = h.frames.entries().next().value!;
    h.frames.delete(id);
    tick(time);
    const state = reference.advance(circuit.timeStep * 128);
    if (time === 50) expect(styleSvg).toHaveBeenLastCalledWith(renderCircuit(circuit, state));
  }
  expect(styleSvg).toHaveBeenCalledTimes(3);
  preview.pause();
  preview.pause();
  expect(styleSvg).toHaveBeenCalledTimes(4);
  expect(styleSvg).toHaveBeenLastCalledWith(renderCircuit(circuit, reference.snapshot()));
  expect(h.frames.size).toBe(0);
  preview.dispose();
});

test("hidden frames stop, resume without catch-up, and disposal discards a pending draw", () => {
  const h = host(), styleSvg = vi.fn((svg: string) => svg);
  const advance = vi.spyOn(CircuitSimulation.prototype, "advance");
  try {
    const preview = mountCircuit(h.container, source, { drawingStyle: { styleSvg } });
    h.document.hidden = true;
    h.document.dispatchEvent(new Event("visibilitychange"));
    expect(h.frames.size).toBe(0);
    h.document.hidden = false;
    h.document.dispatchEvent(new Event("visibilitychange"));
    for (const time of [10000, 10016]) {
      const [id, tick] = h.frames.entries().next().value!;
      h.frames.delete(id);
      tick(time);
    }
    preview.dispose();
    expect(advance).toHaveBeenCalledTimes(2);
    expect(styleSvg).toHaveBeenCalledTimes(2);
    expect(h.frames.size).toBe(0);
  } finally { advance.mockRestore(); }
});

test("scrollable previews center with auto margins without shrinking actual-size SVGs", () => {
  const h = host(), preview = mountCircuit(h.container, source, { paused: true });
  const drawing = h.append.mock.calls[0]![0] as unknown as HTMLElement;
  const svg = drawing.firstElementChild as SVGSVGElement;
  expect(drawing.style.cssText).not.toContain("align-items:center");
  expect(drawing.style.cssText).not.toContain("justify-content:center");
  expect(svg.style.margin).toBe("auto");
  expect(svg.style.flexShrink).toBe("0");
  preview.dispose();
});

