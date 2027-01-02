import { GeometryBudget, type GeometryOptions } from "./geometry-budget.js";
import { resolvePath } from "./files.js";
import { geometryParameters, legacyImportFormats, type SceneNode } from "./scene.js";
import { formatValue, type ScadValue } from "./values.js";

export interface CsgOptions extends Pick<GeometryOptions, "signal" | "maxOperations"> {
  /** Original main source filename; asset references remain relative to its directory. */
  filename?: string;
  maxOutputBytes?: number;
}

function *encode(scene: readonly SceneNode[], options: CsgOptions, budget: GeometryBudget): Generator<void, string> {
  const maximum = options.maxOutputBytes ?? 128 * 1024 * 1024;
  if (!Number.isSafeInteger(maximum) || maximum < 0) throw new RangeError("maxOutputBytes must be a nonnegative safe integer");
  const encoder = new TextEncoder(), parts: string[] = [];
  const sourceDirectory = resolvePath(".", options.filename ?? "<input>").split("/").slice(0, -1);
  let total = 0;
  function write(text: string): void {
    if (text.length > maximum - total) throw new RangeError("output byte limit exceeded");
    total += encoder.encode(text).length;
    if (total > maximum) throw new RangeError("output byte limit exceeded");
    parts.push(text);
  }
  function *string(text: string): Generator<void> {
    write('"');
    let chunk = "";
    for (const character of text) {
      const code = character.codePointAt(0)!;
      if (code === 0 || code >= 0xd800 && code <= 0xdfff) throw new TypeError("CSG export cannot represent string character U+" + code.toString(16).toUpperCase().padStart(4, "0"));
      chunk += character === '"' || character === "\\" ? "\\" + character
        : code < 32 ? "\\u" + code.toString(16).padStart(4, "0") : character;
      if (chunk.length >= 4096) { write(chunk); chunk = ""; }
      if (budget.step()) yield;
    }
    write(chunk + '"');
  }
  function *value(item: ScadValue, depth: number): Generator<void> {
    if (depth > 256) throw new RangeError("scene export nesting limit exceeded");
    if (budget.step()) yield;
    if (item === undefined) write("undef");
    else if (typeof item === "number") write(Number.isNaN(item) ? "(0/0)" : !Number.isFinite(item) ? item < 0 ? "(-1/0)" : "(1/0)" : Object.is(item, -0) ? "-0" : String(item));
    else if (typeof item === "boolean") write(String(item));
    else if (typeof item === "string") yield* string(item);
    else if (Array.isArray(item)) {
      write("[");
      for (let i = 0; i < item.length; i++) { if (i) write(", "); yield* value(item[i], depth + 1); }
      write("]");
    } else if (item.kind === "range") {
      write("["); yield* value(item.start, depth + 1); write(":"); yield* value(item.step, depth + 1); write(":"); yield* value(item.end, depth + 1); write("]");
    } else if (item.kind === "object") {
      write("object(["); let index = 0;
      for (const [name, member] of item.members) {
        if (index++) write(", "); write("["); yield* string(name); write(", "); yield* value(member, depth + 1); write("]");
      }
      write("])");
    } else throw new TypeError("CSG export cannot serialize function values");
  }
  function *node(item: SceneNode, depth: number): Generator<void> {
    if (depth > 256) throw new RangeError("scene export nesting limit exceeded");
    if (budget.step()) yield;
    if (!Object.hasOwn(geometryParameters, item.operation)) throw new TypeError(`Unsupported CSG operation '${item.operation}'`);
    for (const modifier of item.modifiers) if (!["!", "#", "%", "*"].includes(modifier)) throw new TypeError("Invalid CSG modifier");
    write("\t".repeat(depth) + item.modifiers.join("") + item.operation + "(");
    let index = 0;
    for (const name of [...geometryParameters[item.operation]!, "$fn", "$fa", "$fs"]) {
      if (name === "triangles") continue;
      let parameter = item.parameters[name];
      if (item.operation === "polyhedron" && name === "faces") parameter ??= item.parameters.triangles;
      if (parameter === undefined && !Object.hasOwn(item.parameters, name)) continue;
      if (name === "file" && (item.operation === "import" || item.operation === "surface" || legacyImportFormats.has(item.operation)) && parameter !== undefined && parameter !== "") {
        const filename = typeof parameter === "string" ? parameter : formatValue(parameter);
        if (!filename.startsWith("/")) {
          const from = item.location.file, slash = from.lastIndexOf("/");
          const path = resolvePath(slash < 0 ? "." : from.slice(0, slash) || "/", filename);
          const target = path.split("/");
          if (path.startsWith("/") === (sourceDirectory[0] === "")) {
            let common = 0;
            while (common < sourceDirectory.length && sourceDirectory[common] === target[common]) common++;
            parameter = "../".repeat(sourceDirectory.length - common) + target.slice(common).join("/");
          } else parameter = path;
        }
      }
      if (index++) write(", "); write(name + " = "); yield* value(parameter, 0);
    }
    if (item.children.length) {
      write(") {\n");
      for (const child of item.children) yield* node(child, depth + 1);
      write("\t".repeat(depth) + "}\n");
    } else write(");\n");
  }
  for (const item of scene) yield* node(item, 0);
  write("\n");
  return parts.join("");
}

/** Serialize an evaluated model without tessellating it or reading its assets. */
export async function exportCsg(scene: readonly SceneNode[], options: CsgOptions = {}): Promise<string> {
  const budget = new GeometryBudget(options), execution = encode(scene, options, budget);
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const step = execution.next();
      if (step.done) return step.value;
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  } finally { execution.return(""); }
}
