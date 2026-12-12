import { odtLength } from "./odt-length.js";

/** Transform shape coordinates in authored order; outlines stay in page units. */
export function odfDrawTransform(points: {x: number; y: number}[], transform: string): void {
  if (transform.length > 4096) throw new Error("Invalid ODF draw transform");
  let start = 0;
  while (start < transform.length) {
    if (!transform.slice(start).trim()) break;
    const open = transform.indexOf("(", start), close = transform.indexOf(")", open + 1);
    if (open < 0 || close < 0) throw new Error("Invalid ODF draw transform");
    const name = transform.slice(start, open).trim(), values: string[] = [];
    let value = "";
    for (let at = open + 1; at <= close; at++) {
      const character = transform[at]!;
      if (at === close || character === "," || !character.trim()) {
        if (value) { values.push(value); value = ""; }
      } else value += character;
    }
    start = close + 1;
    let a = 1, b = 0, c = 0, d = 1, e = 0, f = 0;
    if (name === "translate") {
      if (!values.length || values.length > 2) throw new Error("Invalid ODF draw translation");
      e = odtLength(values[0]); f = odtLength(values[1] ?? "0pt");
    } else if (name === "scale") {
      if (!values.length || values.length > 2) throw new Error("Invalid ODF draw scale");
      a = Number(values[0]); d = Number(values[1] ?? values[0]);
    } else if (name === "skewX") {
      if (values.length !== 1) throw new Error("Invalid ODF draw skew");
      // ODF uses radians and the historical negative X-shear convention.
      c = -Math.tan(Number(values[0]));
    } else if (name === "rotate") {
      if (values.length !== 1) throw new Error("Invalid ODF draw rotation");
      // ODF radians turn counterclockwise in the top-left page coordinate system.
      const angle = Number(values[0]);
      a = d = Math.cos(angle); c = Math.sin(angle); b = -c;
    } else throw new Error("Unsupported ODF draw transform");
    if (![a, b, c, d, e, f].every(Number.isFinite)) throw new Error("Invalid ODF draw transform");
    for (const point of points) {
      const {x, y} = point;
      point.x = a * x + c * y + e; point.y = b * x + d * y + f;
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Invalid ODF draw transform geometry");
    }
  }
}
