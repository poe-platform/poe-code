import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseHlsDuration } from "safe-bash-command-ffprobe/media";

export function parseVideoSegmentGraph(graph: string, maps: Set<string>) {
  const chains: { input: string; outputs: string[]; expression: string }[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i <= graph.length; i++) {
    const char = graph[i];
    if (char === "'") quoted = !quoted;
    else if (!quoted && char === "\\") i++;
    else if (i === graph.length || (!quoted && char === ";")) {
      let expression = graph.slice(start, i).trim();
      start = i + 1;
      let input = "0:v";
      if (expression.startsWith("[")) {
        const end = expression.indexOf("]");
        if (end < 0) return undefined;
        input = expression.slice(1, end);
        expression = expression.slice(end + 1).trim();
      }
      const outputs: string[] = [];
      while (expression.endsWith("]")) {
        const begin = expression.lastIndexOf("[");
        if (begin < 0) break;
        outputs.unshift(expression.slice(begin + 1, -1));
        expression = expression.slice(0, begin).trim();
      }
      chains.push({ input, outputs, expression });
    }
  }
  const source = chains[0]!;
  const filterStart = source.expression.lastIndexOf(",") + 1;
  const filter = source.expression.slice(filterStart).trim();
  if (filter.split("=", 1)[0]!.split("@", 1)[0] !== "segment") return undefined;
  let argument = filter.slice(filter.indexOf("=") + 1);
  // Decode the graph layer first, leaving quoted backslashes for the option
  // layer. Escaped clock colons are values, not option separators.
  for (const layer of ["graph", "option"]) {
    let decoded = "";
    let quoted = false;
    for (let i = 0; i < argument.length; i++) {
      const char = argument[i]!;
      if (char === "'") quoted = !quoted;
      else if (!quoted && char === "\\" && i + 1 < argument.length) decoded += argument[++i]!;
      else if (layer === "option" && !quoted && char === ":") throw new Error("segment: unexpected option separator");
      else decoded += char;
    }
    argument = decoded;
  }
  const timestamps = argument.startsWith("timestamps=");
  if (!timestamps && !argument.startsWith("frames=")) throw new Error("segment: expected frames or timestamps split points");
  const points = argument.slice(timestamps ? 11 : 7).split("|").map(value => {
    const point = timestamps ? parseHlsDuration(value) : Number(value);
    if (!value || !Number.isFinite(point) || point < 0 ||
        (!timestamps && (![...value].every(char => char >= "0" && char <= "9") || !Number.isSafeInteger(point)))) {
      throw new Error("segment: invalid split point");
    }
    return point;
  });
  if (source.outputs.length !== points.length + 1) throw new Error("segment: output label count does not match split points");
  const [input, selector, ordinal = "0", ...extra] = source.input.split(":");
  if (selector !== "v" || extra.length || ![input, ordinal].every(value => value &&
      [...value].every(char => char >= "0" && char <= "9") && Number.isSafeInteger(Number(value)))) {
    throw new Error("segment: expected a video input label such as 0:v:0");
  }
  const labels = new Set<string>();
  for (const chain of chains) for (const output of chain.outputs) {
    if (!output || labels.has(output)) throw new Error("segment: duplicate or empty output label");
    labels.add(output);
  }
  const visited = new Set([source]);
  const branches = source.outputs.map(output => {
    const filters: string[] = [];
    for (;;) {
      const next = chains.filter(chain => chain !== source && chain.input === output);
      if (!next.length) {
        if (!maps.has(`[${output}]`)) throw new Error("segment: unconnected output");
        return { output, expression: filters.join(",") };
      }
      const chain = next[0]!;
      if (next.length !== 1 || visited.has(chain) || maps.has(`[${output}]`)) throw new Error("segment: output used more than once");
      visited.add(chain);
      const sinkStart = chain.expression.lastIndexOf(",") + 1;
      if (chain.expression.slice(sinkStart).trim() === "nullsink") {
        if (chain.outputs.length) throw new Error("segment: nullsink has no outputs");
        filters.push(chain.expression.slice(0, Math.max(0, sinkStart - 1)));
        return { output: undefined, expression: filters.filter(Boolean).join(",") };
      }
      if (chain.outputs.length !== 1 || !chain.expression) throw new Error("segment: expected one output per downstream filter chain");
      filters.push(chain.expression);
      output = chain.outputs[0]!;
    }
  });
  if (visited.size !== chains.length) throw new Error("segment: unconnected filter chain");
  return { input: Number(input), ordinal: Number(ordinal), points, timestamps, branches,
    expression: source.expression.slice(0, Math.max(0, filterStart - 1)) };
}

export async function partitionVideoSegments(frames: MediaVideoFrame[], points: number[], budget: MediaBudgetTracker, signal?: AbortSignal, timestampScale?: number) {
  signal?.throwIfAborted();
  const retained = (points.length + 1) * 24 + frames.length * 8;
  budget.allocateMemory(retained);
  try {
    const pads: MediaVideoFrame[][] = Array.from({ length: points.length + 1 }, () => []);
    let pad = 0;
    for (const [index, frame] of frames.entries()) {
      await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
      const position = timestampScale === undefined ? index : Math.round(frame.ptsSeconds * timestampScale);
      while (pad < points.length && position >= (timestampScale === undefined ? points[pad]! : Math.round(points[pad]! * timestampScale))) {
        pad++;
        if (pad % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      // Each frame belongs to one pad; retain references without copying pixels.
      pads[pad]!.push(frame);
    }
    return pads;
  } catch (error) {
    budget.releaseMemory(retained);
    throw error;
  }
}
