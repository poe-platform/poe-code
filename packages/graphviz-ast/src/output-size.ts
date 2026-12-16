import type { GraphLayout } from "./layout.js";
import { numeric, pair } from "./metrics.js";

/** Output sizing leaves layout coordinates in points (including plain output). */
export function graphOutputSize(graph: GraphLayout) {
  const requested = graph.attributes.size;
  const [width, height] = pair(requested?.endsWith("!") ? requested.slice(0, -1) : requested, 0);
  let scale = 1;
  if (width > 0 && height > 0) {
    const fit = Math.min((width * 72) / graph.width, (height * 72) / graph.height);
    scale = fit < 1 ? fit : requested?.endsWith("!") ? fit : 1;
  }
  const dpi = numeric(graph.attributes.dpi ?? graph.attributes.resolution, 96, Number.MIN_VALUE);
  return {
    scale,
    width: (graph.width * scale * dpi) / 96,
    height: (graph.height * scale * dpi) / 96
  };
}
