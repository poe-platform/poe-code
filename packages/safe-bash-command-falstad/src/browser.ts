import { CircuitSimulation, parseCircuit, renderCircuit, type CircuitRenderOptions } from "safe-bash-circuit-engine";
export { CircuitSimulation, parseCircuit, renderCircuit, formatQuantity } from "safe-bash-circuit-engine";
export type { Circuit, CircuitState, CircuitLimits, CircuitRenderOptions } from "safe-bash-circuit-engine";

export interface CircuitPreviewOptions {
  readonly theme?: "light" | "dark";
  readonly paused?: boolean;
  readonly drawingStyle?: { readonly styleSvg: (svg: string) => string };
}
export interface CircuitPreview {
  play(): void;
  pause(): void;
  dispose(): void;
}

/** Mounts an entirely offline SVG preview. The caller owns the container. */
export function mountCircuit(container: HTMLElement, source: string, options: CircuitPreviewOptions = {}): CircuitPreview {
  const circuit = parseCircuit(source);
  const simulation = new CircuitSimulation(circuit, { maxSteps: 10_000_000, maxWork: 50_000_000_000 });
  simulation.step();
  const document = container.ownerDocument, window = document.defaultView;
  if (!window) throw new Error("circuit preview requires a browser window");
  const renderOptions: CircuitRenderOptions = { theme: options.theme ?? "light", ...(options.drawingStyle && { drawingStyle: options.drawingStyle }) };
  const drawing = document.createElement("div");
  drawing.setAttribute("data-circuit-preview", "");
  drawing.style.cssText = "display:flex;align-items:center;justify-content:center;width:100%;height:100%;min-height:0;overflow:auto";
  const draw = (): void => {
    drawing.innerHTML = renderCircuit(circuit, simulation.snapshot(), renderOptions);
    const svg = drawing.firstElementChild as SVGSVGElement;
    svg.style.display = "block";
    svg.style.maxWidth = "100%";
    svg.style.maxHeight = "100%";
    svg.style.height = "auto";
  };
  draw();
  container.append(drawing);
  let playing = !options.paused, disposed = false, frame: number | undefined;
  const cancel = (): void => { if (frame !== undefined) window.cancelAnimationFrame(frame); frame = undefined; };
  const schedule = (): void => {
    if (!disposed && playing && !document.hidden && frame === undefined) frame = window.requestAnimationFrame(tick);
  };
  const tick = (): void => {
    frame = undefined;
    if (disposed || !playing || document.hidden) return;
    try {
      simulation.advance(circuit.timeStep * 128);
      draw(); schedule();
    } catch (error) {
      playing = false;
      drawing.setAttribute("role", "alert");
      drawing.textContent = error instanceof Error ? error.message : String(error);
    }
  };
  const visibility = (): void => { if (document.hidden) cancel(); else schedule(); };
  const preview: CircuitPreview = {
    play() { if (disposed) return; playing = true; schedule(); },
    pause() { if (disposed) return; playing = false; cancel(); },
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
