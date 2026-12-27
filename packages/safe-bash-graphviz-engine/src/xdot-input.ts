import type { Attributes } from "@poe-code/graphviz-ast";
import type { Operation } from "./structured-output.js";

function decodeString(bytes: Uint8Array): string {
  try {
    // Length-prefixed fields contain text, so an initial U+FEFF is content.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new SyntaxError("invalid UTF-8 xdot string");
  }
}

function xdotReader(bytes: Uint8Array) {
  let offset = 0;
  const space = () => {
    while ([9, 10, 13, 32].includes(bytes[offset]!)) offset++;
    return offset < bytes.length;
  };
  const token = () => {
    space();
    const start = offset;
    while (offset < bytes.length && ![9, 10, 13, 32].includes(bytes[offset]!)) offset++;
    if (offset === start) throw new SyntaxError("incomplete xdot operation");
    return new TextDecoder().decode(bytes.subarray(start, offset));
  };
  const number = () => {
    const result = Number(token());
    if (!Number.isFinite(result)) throw new SyntaxError("invalid xdot number");
    return result;
  };
  const count = () => {
    const result = number();
    if (!Number.isSafeInteger(result) || result < 0 || result > bytes.length - offset)
      throw new SyntaxError("invalid xdot length");
    return result;
  };
  const string = () => {
    const length = count();
    space();
    if (bytes[offset++] !== 45 || offset + length > bytes.length)
      throw new SyntaxError("invalid xdot string");
    const input = bytes.subarray(offset, offset + length);
    offset += length;
    return input;
  };
  return { space, token, number, count, string };
}

/** Decode retained xdot strings using their UTF-8 byte lengths, without executing them. */
export function xdotAttributes(attributes: Attributes): Record<string, string | Operation[]> {
  return Object.fromEntries(
    Object.entries(attributes).map(([key, value]) => {
      if (!["_draw_", "_ldraw_", "_hdraw_", "_tdraw_", "_hldraw_", "_tldraw_"].includes(key))
        return [key, value];
      const bytes = new TextEncoder().encode(value);
      const { space, token, number, count, string } = xdotReader(bytes);
      const operations: Operation[] = [];
      while (space()) {
        const op = token();
        switch (op) {
          case "c":
          case "C": {
            const color = string();
            const linear = color[0] === 91;
            if (!linear && color[0] !== 40) {
              operations.push({ op, grad: "none", color: decodeString(color) });
              break;
            }
            if (color[color.length - 1] !== (linear ? 93 : 41))
              throw new SyntaxError("invalid xdot gradient");
            const gradient = xdotReader(color.subarray(1, -1));
            const p0 = [gradient.number(), gradient.number()];
            if (!linear) p0.push(gradient.number());
            const p1 = [gradient.number(), gradient.number()];
            if (!linear) p1.push(gradient.number());
            const stops: { frac: number; color: string }[] = [];
            for (let remaining = gradient.count(); remaining; remaining--)
              stops.push({ frac: gradient.number(), color: decodeString(gradient.string()) });
            if (gradient.space()) throw new SyntaxError("invalid xdot gradient");
            operations.push({ op, grad: linear ? "linear" : "radial", p0, p1, stops });
            break;
          }
          case "S":
            operations.push({ op, style: decodeString(string()) });
            break;
          case "F":
            operations.push({ op, size: number(), face: decodeString(string()) });
            break;
          case "t":
            operations.push({ op, fontchar: number() });
            break;
          case "T": {
            const pt = [number(), number()],
              align = number(),
              width = number();
            operations.push({
              op,
              pt,
              align: align < 0 ? "l" : align > 0 ? "r" : "c",
              width,
              text: decodeString(string())
            });
            break;
          }
          case "e":
          case "E":
            operations.push({ op, rect: [number(), number(), number(), number()] });
            break;
          case "I":
            operations.push({ op, rect: [number(), number(), number(), number()], name: decodeString(string()) });
            break;
          case "L":
          case "B":
          case "b":
          case "P":
          case "p": {
            const points: [number, number][] = [];
            for (let remaining = count(); remaining; remaining--) points.push([number(), number()]);
            // Bézier fill letters are reversed between xdot strings and Graphviz JSON.
            operations.push({ op: op === "B" ? "b" : op === "b" ? "B" : op, points });
            break;
          }
          default:
            throw new SyntaxError(`unsupported xdot operation: ${op}`);
        }
      }
      return [key, operations];
    })
  );
}
