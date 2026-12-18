import { loadWasmSync } from "#svg-wasm";
import { createRenderer } from "../dist/renderer.js";
import { fonts } from "../dist/font.js";

/** The same metered, isolated renderer used by SVG artwork, without image/PDF imports. */
export function rasterizeSvg(source: string, scale = 1): { width: number; height: number; data: Uint8Array } {
  const renderer = createRenderer(loadWasmSync());
  renderer.budget(100_000_000);
  try {
    const svg = new renderer.Resvg(source, {
      dpi: 96, fitTo: { mode: "zoom", value: scale },
      font: { fontBuffers: fonts, defaultFontSize: 16, defaultFontFamily: "Liberation Sans", sansSerifFamily: "Liberation Sans" }
    });
    try {
      if (svg.imagesToResolve().length) throw new SyntaxError("External SVG resources are not supported");
      const image = svg.render();
      try { return { width: image.width, height: image.height, data: image.pixels }; }
      finally { image.free(); }
    } finally { svg.free(); }
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) throw new RangeError("SVG rendering resource limit exceeded");
    throw error;
  }
}
