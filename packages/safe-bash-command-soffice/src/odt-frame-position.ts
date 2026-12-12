import { odtLength } from "./odt-length.js";

/** Compose ODF transforms in authored order before applying text insets. */
export function odtFramePosition(x: string | undefined, y: string | undefined, transform: string | undefined): {x: number; y: number; rotation: number} {
  const position = {x: odtLength(x ?? "0pt"), y: odtLength(y ?? "0pt"), rotation: 0};
  if (!transform) return position;
  let start = 0;
  while (start < transform.length) {
    const open = transform.indexOf("(", start);
    if (open < 0) break;
    const close = transform.indexOf(")", open + 1);
    if (close < 0) throw new Error("Invalid ODP frame transform");
    const name = transform.slice(start, open).trim();
    start = close + 1;
    if (name !== "translate" && name !== "rotate") continue;
    const values: string[] = [];
    let value = "";
    for (let at = open + 1; at <= close; at++) {
      const character = transform[at]!;
      if (at === close || character === "," || !character.trim()) {
        if (value) { values.push(value); value = ""; }
      } else value += character;
    }
    if (name === "rotate") {
      const angle = Number(values[0]);
      if (values.length !== 1 || !Number.isFinite(angle)) throw new Error("Invalid ODP frame rotation");
      // ODF angles are radians; positive angles turn counterclockwise on the page.
      const cos = Math.cos(angle), sin = Math.sin(angle), {x, y} = position;
      position.x = cos * x + sin * y;
      position.y = -sin * x + cos * y;
      position.rotation += angle;
      continue;
    }
    if (!values.length || values.length > 2) throw new Error("Invalid ODP frame translation");
    position.x += odtLength(values[0]);
    position.y += odtLength(values[1] ?? "0pt");
  }
  return position;
}
