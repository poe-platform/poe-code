import { afterEach, expect, test, vi } from "vitest";
import { buildGeometry, evaluateScad, exportHtml } from "./index.js";
import { mountViewer } from "./viewer.js";
import { axisPixels } from "./axes.js";

afterEach(() => vi.unstubAllGlobals());

async function viewer() {
  const geometry = await buildGeometry((await evaluateScad("cube(2);")).scene);
  const html = await exportHtml(geometry!);
  const start = html.indexOf('>', html.indexOf('<script id="model"')) + 1;
  const data = html.slice(start, html.indexOf('</script>', start));
  const drawArrays = vi.fn(), frames = new Map<number, FrameRequestCallback>();
  const gl = new Proxy({ drawArrays }, { get: (target, key) => key === "drawArrays" ? target.drawArrays : () => true });
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => gl, dataset: {} as Record<string, string>,
    getBoundingClientRect: () => ({ width: 640, height: 480 }), width: 640, height: 480
  });
  const status = { textContent: "Opening model…" };
  const buttons = new Map(["#reset", "#zoom-in", "#zoom-out", "#projection", "#save-image"].map(id => [id, Object.assign(new EventTarget(), { setAttribute: vi.fn() })]));
  vi.stubGlobal("document", { querySelector: (selector: string) => selector === "canvas" ? canvas : selector === "#model" ? { textContent: data } : selector === "#status" ? status : buttons.get(selector) });
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  let nextFrame = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect = disconnect; });
  return { canvas, status, buttons, frames, drawArrays, disconnect };
}

test("restores an offline viewer after repeated graphics resets without retaining controls or resize observers", async () => {
  const state = await viewer();
  await mountViewer(axisPixels);
  for (let cycle = 0; cycle < 2; cycle++) {
    state.buttons.get("#zoom-in")!.dispatchEvent(new Event("click"));
    expect(state.frames.size).toBe(1);
    const lost = new Event("webglcontextlost", { cancelable: true });
    state.canvas.dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    expect(state.frames.size).toBe(0);
    expect(state.disconnect).toHaveBeenCalledTimes(cycle + 1);
    state.buttons.get("#zoom-in")!.dispatchEvent(new Event("click"));
    expect(state.frames.size).toBe(0);
    const previous = state.drawArrays.mock.calls.length;
    state.canvas.dispatchEvent(new Event("webglcontextrestored"));
    await vi.waitFor(() => expect(state.drawArrays.mock.calls.length).toBeGreaterThan(previous), { interval: 1 });
    expect(state.status.textContent).toContain("Drag to orbit");
  }
  state.buttons.get("#zoom-in")!.dispatchEvent(new Event("click"));
  expect(state.frames.size).toBe(1);
});

test("accepts a graphics reset while embedded model data is still opening", async () => {
  const state = await viewer();
  const opening = mountViewer(axisPixels);
  const lost = new Event("webglcontextlost", { cancelable: true });
  state.canvas.dispatchEvent(lost);
  await opening;
  expect(lost.defaultPrevented).toBe(true);
  expect(state.drawArrays).not.toHaveBeenCalled();
  state.canvas.dispatchEvent(new Event("webglcontextrestored"));
  await vi.waitFor(() => expect(state.drawArrays).toHaveBeenCalled(), { interval: 1 });
  expect(state.status.textContent).toContain("Drag to orbit");
});
