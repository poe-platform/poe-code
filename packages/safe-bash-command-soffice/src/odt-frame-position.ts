import { odtLength } from "./odt-length.js";

/** Compose frame position with authored translations before applying text insets. */
export function odtFramePosition(x: string | undefined, y: string | undefined, transform: string | undefined): {x: number; y: number} {
  const position = {x: odtLength(x ?? "0pt"), y: odtLength(y ?? "0pt")};
  if (!transform) return position;
  let start = 0;
  while (start < transform.length) {
    const open = transform.indexOf("(", start);
    if (open < 0) break;
    const close = transform.indexOf(")", open + 1);
    if (close < 0) throw new Error("Invalid ODP frame transform");
    const name = transform.slice(start, open).trim();
    start = close + 1;
    // Leave other operations at their existing behavior; this only adds translations.
    if (name !== "translate") continue;
    const values: string[] = [];
    let value = "";
    for (let at = open + 1; at <= close; at++) {
      const character = transform[at]!;
      if (at === close || character === "," || !character.trim()) {
        if (value) { values.push(value); value = ""; }
      } else value += character;
    }
    if (!values.length || values.length > 2) throw new Error("Invalid ODP frame translation");
    position.x += odtLength(values[0]);
    position.y += odtLength(values[1] ?? "0pt");
  }
  return position;
}
