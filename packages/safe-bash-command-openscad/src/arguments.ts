import type { ExportOptions } from "openscad-engine";

export type OutputFormat = ExportOptions["format"] | "png" | "html" | "echo" | "csg";
export interface Arguments {
  input: string;
  outputs: { filename: string; format: OutputFormat }[];
  defines: string[];
  width: number;
  height: number;
  camera?: number[];
  projection: "orthographic" | "perspective";
  title?: string;
  dependencies?: string;
  parameterFile?: string;
  parameterSet?: string;
  quiet: boolean;
  hardwarnings: boolean;
  preview?: boolean;
  help: boolean;
  version: boolean;
}

export const help = `Usage: openscad [options] input.scad

  -o FILE                  Export a model, image or standalone HTML viewer
  --export-format FORMAT   stl, asciistl, off, obj, amf, 3mf, wrl, svg, dxf, png, html, echo, csg
  -D NAME=EXPRESSION       Override a model parameter; may be repeated
  -p FILE -P SET           Load a saved customizer parameter set
  --imgsize WIDTH,HEIGHT   PNG dimensions (default 800,600)
  --camera VALUES          Eye,target (6 values) or target,rotation,distance (7)
  --projection o|p         Orthographic or perspective image
  --viewall --autocenter   Fit the model in the image (the default)
  --title TEXT             Model or HTML title
  -d FILE                  Write Makefile dependencies
  --render --preview       Set $preview to false or true
  --hardwarnings           Stop when evaluation reports a warning
  -q, --quiet              Suppress echo messages and warnings
  --help --version

Repeat -o to export several formats from one evaluation. Use - for stdin or
stdout; stdout requires --export-format. Includes and assets use the virtual
filesystem and OPENSCADPATH. HTML includes its model and viewer for offline use.
`;

export function parseArguments(args: readonly string[]): Arguments {
  const result: Arguments = { input: "-", outputs: [], defines: [], width: 800, height: 600, projection: "orthographic", quiet: false, hardwarnings: false, help: false, version: false };
  const outputs: string[] = []; let format: string | undefined, input = false, end = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!end && arg === "--") { end = true; continue; }
    const equal = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = equal >= 0 ? arg.slice(0, equal) : arg;
    const value = (): string => {
      if (equal >= 0) return arg.slice(equal + 1);
      if (i + 1 >= args.length) throw new Error(`${name} requires a value`);
      return args[++i]!;
    };
    if (!end && name === "-o") outputs.push(value());
    else if (!end && arg.startsWith("-o") && !arg.startsWith("--") && arg.length > 2) outputs.push(arg.slice(2));
    else if (!end && name === "--export-format") format = value();
    else if (!end && name === "-D") result.defines.push(value());
    else if (!end && (name === "-p" || name === "--p")) result.parameterFile = value();
    else if (!end && (name === "-P" || name === "--P")) result.parameterSet = value();
    else if (!end && arg.startsWith("-p") && !arg.startsWith("--") && arg.length > 2) result.parameterFile = arg.slice(2);
    else if (!end && arg.startsWith("-P") && !arg.startsWith("--") && arg.length > 2) result.parameterSet = arg.slice(2);
    else if (!end && arg.startsWith("-D") && arg.length > 2) result.defines.push(arg.slice(2));
    else if (!end && name === "--imgsize") {
      const dimensions = value().split(",").map(Number);
      if (dimensions.length !== 2 || !dimensions.every(n => Number.isSafeInteger(n) && n > 0)) throw new Error("--imgsize requires two positive integers");
      [result.width, result.height] = dimensions as [number, number];
    } else if (!end && name === "--camera") {
      const camera = value().split(",").map(Number);
      if (![6, 7].includes(camera.length) || !camera.every(Number.isFinite) || camera.length === 7 && camera[6]! <= 0) throw new Error("--camera requires six finite coordinates or seven camera values with a positive distance");
      result.camera = camera;
    } else if (!end && name === "--projection") {
      const projection = value();
      if (!["o", "p", "orthographic", "perspective"].includes(projection)) throw new Error("--projection must be o or p");
      result.projection = projection === "o" || projection === "orthographic" ? "orthographic" : "perspective";
    } else if (!end && name === "--title") result.title = value();
    else if (!end && name === "-d") result.dependencies = value();
    else if (!end && (arg === "--quiet" || arg === "-q")) result.quiet = true;
    else if (!end && arg === "--hardwarnings") result.hardwarnings = true;
    else if (!end && arg === "--render") result.preview ??= false;
    else if (!end && arg === "--preview") result.preview = true;
    else if (!end && (arg === "--viewall" || arg === "--autocenter")) continue;
    else if (!end && (arg === "--help" || arg === "-h")) result.help = true;
    else if (!end && (arg === "--version" || arg === "-v")) result.version = true;
    else if (!end && arg.startsWith("-") && arg !== "-") throw new Error(`unknown option '${arg}'`);
    else { if (input) throw new Error("expected one input SCAD file"); result.input = arg; input = true; }
  }
  if (result.help || result.version) return result;
  if (!outputs.length) throw new Error("an output is required; use -o FILE or -o - --export-format FORMAT");
  for (const filename of outputs) {
    let selected = (format ?? filename.slice(filename.lastIndexOf(".") + 1)).toLowerCase();
    if (selected === "binstl") selected = "stl";
    if (!["stl", "asciistl", "off", "obj", "amf", "3mf", "wrl", "svg", "dxf", "png", "html", "echo", "csg"].includes(selected)) throw new Error(`unsupported export format '${selected}'`);
    if (!filename) throw new Error("output filename must not be empty");
    result.outputs.push({ filename, format: selected as OutputFormat });
  }
  return result;
}
