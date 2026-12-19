import { beforeEach, expect, test, vi } from "vitest";
import { renderGraph, settings } from "./index.js";

const conversion = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@poe-code/image-ast", () => ({
  default: (_svg: Uint8Array, options: { signal?: AbortSignal }) => ({
    metadata: async () => ({ width: 16, height: 36 }),
    toFormat: () => ({ toBuffer: () => conversion.run(options.signal) })
  })
}));
vi.mock("safe-bash-svg-engine", () => ({
  renderSvgDocument: (_svg: string, _format: string, options: { signal?: AbortSignal }) =>
    conversion.run(options.signal)
}));

beforeEach(() => conversion.run.mockReset());

test.each(["pdf", "png", "jpg", "jpeg", "webp"])(
  "%s bounds converted output and forwards cancellation",
  async (format) => {
    const controller = new AbortController();
    const bytes = new Uint8Array([1, 2, 3]);
    conversion.run.mockResolvedValue(bytes);
    for (const maxOutputBytes of [0, 2]) {
      await expect(
        renderGraph(
          "digraph { a -> b }",
          format,
          "dot",
          {},
          settings({ limits: { maxOutputBytes } }),
          controller.signal
        )
      ).rejects.toThrow("output byte limit exceeded");
    }
    expect(
      await renderGraph(
        "digraph { a -> b }",
        format,
        "dot",
        {},
        settings({ limits: { maxOutputBytes: 3 } }),
        controller.signal
      )
    ).toEqual(bytes);
    expect(conversion.run).toHaveBeenLastCalledWith(controller.signal);

    const reason = new Error("cancelled during conversion");
    conversion.run.mockImplementation(async () => {
      controller.abort(reason);
      return bytes;
    });
    await expect(
      renderGraph("digraph { a -> b }", format, "dot", {}, settings({}), controller.signal)
    ).rejects.toBe(reason);
  }
);

test.each(["png", "jpeg", "webp"])("%s rejects excess pixels before encoding", async format => {
  await expect(renderGraph("digraph { a -> b }", format, "dot", {},
    settings({ limits: { maxPixels: 16 * 36 - 1 } }))).rejects.toThrow("raster pixel limit exceeded");
  expect(conversion.run).not.toHaveBeenCalled();
});
