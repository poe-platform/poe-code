import type { XmlElement } from "@poe-code/xml-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Reject oversized strings before allocating their UTF-8 representation. */
export function takeSvgBytes(value: string, remaining: number, scope: "input" | "element"): number {
  if (remaining === Infinity) return remaining;
  if (value.length > remaining) throw new RangeError(`SVG ${scope} byte limit exceeded`);
  remaining -= new TextEncoder().encode(value).byteLength;
  if (remaining < 0) throw new RangeError(`SVG ${scope} byte limit exceeded`);
  return remaining;
}

/** Bound work within a node, before style resolution or either renderer sees it. */
export async function checkSvgElements(root: XmlElement, limit: number, signal: AbortSignal): Promise<void> {
  if (limit === Infinity) return;
  const pending = [root];
  while (pending.length) {
    await yieldTurn(signal);
    const node = pending.pop()!;
    let remaining = limit;
    for (const attribute of node.attributes) remaining = takeSvgBytes(attribute.value, remaining, "element");
    for (const item of node.content) {
      if (item.kind === "element") pending.push(item);
      else remaining = takeSvgBytes(item.text, remaining, "element");
    }
  }
}
