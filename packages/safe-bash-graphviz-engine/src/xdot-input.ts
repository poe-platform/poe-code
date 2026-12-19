import type { Attributes } from "@poe-code/graphviz-ast";
import type { Operation } from "./structured-output.js";

/** Decode retained xdot strings using their UTF-8 byte lengths, without executing them. */
export function xdotAttributes(attributes: Attributes): Record<string, string | Operation[]> {
  return Object.fromEntries(
    Object.entries(attributes).map(([key, value]) => {
      if (!["_draw_", "_ldraw_", "_hdraw_", "_tdraw_", "_hldraw_", "_tldraw_"].includes(key))
        return [key, value];
      const bytes = new TextEncoder().encode(value);
      let offset = 0;
      const space = () => {
        while ([9, 10, 13, 32].includes(bytes[offset]!)) offset++;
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
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(input);
        } catch {
          throw new SyntaxError("invalid UTF-8 xdot string");
        }
      };
      const operations: Operation[] = [];
      space();
      while (offset < bytes.length) {
        const op = token();
        switch (op) {
          case "c":
          case "C":
            operations.push({ op, grad: "none", color: string() });
            break;
          case "S":
            operations.push({ op, style: string() });
            break;
          case "F":
            operations.push({ op, size: number(), face: string() });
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
              text: string()
            });
            break;
          }
          case "e":
          case "E":
            operations.push({ op, rect: [number(), number(), number(), number()] });
            break;
          case "I":
            operations.push({ op, rect: [number(), number(), number(), number()], name: string() });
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
        space();
      }
      return [key, operations];
    })
  );
}
