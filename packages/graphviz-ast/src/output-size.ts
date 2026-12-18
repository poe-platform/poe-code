import type { GraphLayout } from "./layout.js";
import { numeric, pair } from "./metrics.js";
import { finite } from "./numbers.js";

/** Output sizing leaves layout coordinates in points (including plain output). */
export function graphOutputSize(graph: GraphLayout) {
  const requested = graph.attributes.size;
  const [width, height] = pair(requested?.endsWith("!") ? requested.slice(0, -1) : requested, 0);
  let scale = 1;
  if (width > 0 && height > 0) {
    const fit = finite(Math.min(finite(width * 72) / graph.width, finite(height * 72) / graph.height));
    scale = fit < 1 ? fit : requested?.endsWith("!") ? fit : 1;
  }
  const dpi = numeric(graph.attributes.dpi ?? graph.attributes.resolution, 96, Number.MIN_VALUE);
  return {
    scale,
    width: finite((graph.width * scale * dpi) / 96),
    height: finite((graph.height * scale * dpi) / 96)
  };
}
