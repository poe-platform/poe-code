/// <reference lib="dom.iterable" />
import { CircuitSimulation, parseCircuit, renderCircuit, type CircuitRenderOptions } from "safe-bash-circuit-engine";
export { CircuitSimulation, parseCircuit, renderCircuit, formatQuantity } from "safe-bash-circuit-engine";
export type { Circuit, CircuitState, CircuitLimits, CircuitRenderOptions } from "safe-bash-circuit-engine";

export interface CircuitPreviewOptions {
  readonly theme?: "light" | "dark";
  readonly paused?: boolean;
  readonly drawingStyle?: { readonly styleSvg: (svg: string, options?: { embedFont?: boolean }) => string };
}
export interface CircuitPreview {
  play(): void;
  pause(): void;
  dispose(): void;
}

// Preserve unchanged SVG subtrees. Switches, traces and custom styles can
// change structure, so replace branches whose children no longer line up.
function updateNode(current: Node, next: Node): void {
  if (current.isEqualNode(next)) return;
  if (current.nodeType !== 1 || current.nodeName !== next.nodeName || current.childNodes.length !== next.childNodes.length) {
    current.parentNode!.replaceChild(next, current);
    return;
  }
  const element = current as Element, target = next as Element;
  for (const name of element.getAttributeNames()) {
    if (!target.hasAttribute(name)) element.removeAttribute(name);
  }
  for (const name of target.getAttributeNames()) {
    const value = target.getAttribute(name)!;
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
  }
  for (let i = next.childNodes.length - 1; i >= 0; i--) updateNode(current.childNodes[i]!, next.childNodes[i]!);
}

/** Mounts an entirely offline SVG preview. The caller owns the container. */
export function mountCircuit(container: HTMLElement, source: string, options: CircuitPreviewOptions = {}): CircuitPreview {
  const circuit = parseCircuit(source);
  const simulation = new CircuitSimulation(circuit, { maxSteps: 10_000_000, maxWork: 50_000_000_000 });
  simulation.step();
  const document = container.ownerDocument, window = document.defaultView;
  if (!window) throw new Error("circuit preview requires a browser window");
  let renderOptions: CircuitRenderOptions = { theme: options.theme ?? "light", ...(options.drawingStyle && { drawingStyle: options.drawingStyle }) };
  const drawing = document.createElement("div");
  drawing.setAttribute("data-circuit-preview", "");
  drawing.style.cssText = "display:flex;width:100%;height:100%;min-height:0;overflow:auto";
  const staging = document.createElement("div");
  const draw = (state = simulation.snapshot()): void => {
    const target = drawing.firstChild ? staging : drawing;
    target.innerHTML = renderCircuit(circuit, state, renderOptions);
    const svg = target.firstElementChild as SVGSVGElement;
    const style = options.drawingStyle;
    if (target === drawing && style && window.FontFace) {
      const embedded = svg.querySelector("style");
      const url = embedded?.textContent?.match(/^@font-face\{font-family:"Gallery Ink";src:(url\("data:font\/woff2;base64,[A-Za-z0-9+/=]+"\))/);
      if (url) {
        if (!Array.from(document.fonts).some(face => face.family === "Gallery Ink" || face.family === '"Gallery Ink"')) {
          const face = new window.FontFace("Gallery Ink", url[1]!);
          document.fonts.add(face);
          face.load().catch(() => document.fonts.delete(face));
        }
        embedded!.remove();
        renderOptions = { ...renderOptions, drawingStyle: { styleSvg: svg => style.styleSvg(svg, { embedFont: false }) } };
      }
    }
    svg.style.display = "block";
    svg.style.margin = "auto";
    svg.style.flexShrink = "0";
    svg.style.maxWidth = "100%";
    svg.style.maxHeight = "100%";
    svg.style.height = "auto";
    if (target === staging) {
      updateNode(drawing.firstElementChild!, svg);
      staging.replaceChildren();
    }
  };
  draw();
  container.append(drawing);
  let playing = !options.paused, disposed = false, frame: number | undefined;
  const cancel = (): void => { if (frame !== undefined) window.cancelAnimationFrame(frame); frame = undefined; };
  const schedule = (): void => {
    if (!disposed && playing && !document.hidden && frame === undefined) frame = window.requestAnimationFrame(tick);
  };
  let lastDraw = -Infinity, pending = false;
  const fail = (error: unknown): void => {
    playing = pending = false;
    drawing.setAttribute("role", "alert");
    drawing.textContent = error instanceof Error ? error.message : String(error);
  };
  const tick = (time: number): void => {
    frame = undefined;
    if (disposed || !playing || document.hidden) return;
    try {
      const state = simulation.advance(circuit.timeStep * 128);
      pending = true;
      if (time - lastDraw >= 50) {
        draw(state);
        lastDraw = time;
        pending = false;
      }
      schedule();
    } catch (error) { fail(error); }
  };
  const visibility = (): void => { if (document.hidden) cancel(); else schedule(); };
  const preview: CircuitPreview = {
    play() { if (disposed) return; playing = true; schedule(); },
    pause() {
      if (disposed) return;
      playing = false;
      cancel();
      lastDraw = -Infinity;
      if (pending) {
        pending = false;
        try { draw(); } catch (error) { fail(error); }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true; cancel(); document.removeEventListener("visibilitychange", visibility);
      drawing.remove();
    }
  };
  document.addEventListener("visibilitychange", visibility);
  schedule();
  return preview;
}
