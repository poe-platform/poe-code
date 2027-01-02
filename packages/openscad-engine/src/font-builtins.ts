import type { Builtin } from "./builtins.js";
import type { OpenTypeFont } from "./opentype.js";
import { layoutText, selectTextFont } from "./text-layout.js";
import type { ScadObject, ScadValue } from "./values.js";
import { geometryParameters } from "./scene.js";

const object = (members: Record<string, ScadValue>): ScadObject => ({ kind: "object", members: new Map(Object.entries(members)) });

export function fontBuiltins(fonts: () => readonly OpenTypeFont[], step: () => boolean): Readonly<Record<string, Builtin>> {
  return {
    textmetrics: {
      parameters: geometryParameters.text!,
      *evaluate([text = "", size = 10, name = "", direction = "ltr", language = "en", script = "", halign = "", valign = "", spacing = 1], allocate) {
        if (typeof text !== "string" || typeof size !== "number" || typeof name !== "string" || typeof halign !== "string" || typeof valign !== "string" || typeof spacing !== "number" || typeof direction !== "string" || typeof language !== "string" || typeof script !== "string") return undefined;
        const font = yield* selectTextFont(name, fonts(), step);
        const layout = yield* layoutText({ text, size, font: name, halign, valign, spacing, direction, language, script }, font, step, allocate);
        allocate(16);
        return object({ position: layout.position, size: layout.size, ascent: layout.ascent, descent: layout.descent, offset: layout.offset, advance: layout.advance });
      }
    },
    fontmetrics: {
      parameters: ["size", "font"],
      *evaluate([size = 10, name = ""], allocate) {
        if (typeof size !== "number" || !Number.isFinite(size) || typeof name !== "string") return undefined;
        const font = yield* selectTextFont(name, fonts(), step), metrics = font.metrics();
        const scale = (value: number): number => Math.round(value * 100 / 72 / font.unitsPerEm * 100000) / 100000 * size;
        allocate(12 + font.family.length + font.style.length);
        return object({ nominal: object({ ascent: scale(metrics.ascent), descent: scale(metrics.descent) }), max: object({ ascent: scale(metrics.maxAscent), descent: scale(metrics.maxDescent) }), interline: scale(metrics.interline), font: object({ family: font.family, style: font.style }) });
      }
    }
  };
}
