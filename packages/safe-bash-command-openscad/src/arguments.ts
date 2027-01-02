import type { ExportOptions, PdfOptions, SvgOptions } from "openscad-engine";

export type OutputFormat = ExportOptions["format"] | "png" | "html" | "echo" | "csg" | "param" | "ast";
export interface Arguments {
  input: string;
  outputs: { filename: string; format: OutputFormat }[];
  defines: string[];
  width: number;
  height: number;
  camera?: number[];
  viewAll?: boolean;
  autoCenter?: boolean;
  edges?: boolean;
  axes?: boolean;
  scales?: boolean;
  projection?: "orthographic" | "perspective";
  title?: string;
  colorScheme?: string;
  dependencies?: string;
  summary?: string[];
  summaryFile?: string;
  parameterFile?: string;
  parameterSet?: string;
  animationFrames?: number;
  animationSharding?: readonly [number, number];
  quiet: boolean;
  hardwarnings: boolean;
  checkParameters?: boolean;
  checkParameterRanges?: boolean;
  csgLimit?: number;
  preview?: boolean | "throwntogether";
  help: boolean;
  version: boolean;
  helpExport: boolean;
  pdf: PdfOptions;
  svg: SvgOptions;
}

export const help = `Usage: openscad [options] input.scad

  -o FILE                  Export a model, image or standalone HTML viewer
  --export-format FORMAT   stl, asciistl, binstl, off, obj, amf, 3mf, wrl, pov, pdf, svg, dxf, png, html, echo, csg, param, ast
  -O SECTION/KEY=VALUE     PDF and SVG export settings; see --help-export
  -D NAME=EXPRESSION       Override a model parameter; may be repeated
  -p FILE -P SET           Load a saved customizer parameter set
  --imgsize WIDTH,HEIGHT   PNG dimensions (default 800,600)
  --animate FRAMES         Export numbered frames with $t from 0 to (FRAMES-1)/FRAMES
  --animate-sharding I/N   Export shard I of N, retaining global frame numbers
  --camera VALUES          PNG/HTML/POV eye,target (6) or target,rotation,distance (7)
  --projection o|p         Orthographic or perspective view (default p)
  --viewall                Fit the model while retaining camera direction
  --autocenter             Center the model when fitting the camera
  --view axes,scales,edges  Show axes, coordinate scales and/or mesh edges
  --colorscheme NAME       PNG/HTML palette (default Cornfield), e.g. Metallic
  --title TEXT             Model or HTML title
  -d FILE                  Write Makefile dependencies
  --summary CATEGORY       Repeat for geometry, bounding-box, time, camera, cache, all
  --summary-file FILE      Write summary JSON; - writes stdout
  --render --preview[=throwntogether]  Select rendered or preview images
  --csglimit COUNT         Limit normalized preview operations (default 100000)
  --check-parameters BOOL  Warn about undeclared or excess user arguments (default true)
  --check-parameter-ranges BOOL  Warn about invalid numeric ranges (default false)
  --hardwarnings           Stop when evaluation reports a warning
  -q, --quiet              Suppress echo messages and warnings
  --help --version

Repeat -o to export several formats from one evaluation. Use - for stdin or
stdout; stdout requires --export-format. Includes and assets use the virtual
filesystem and OPENSCADPATH. HTML includes its model and viewer for offline use.
STL defaults to ASCII; use --export-format=binstl for binary STL.
`;

export const exportHelp = `PDF export settings: -O export-pdf/KEY=VALUE

  paper-size          a6, a5, a4 (default), a3, letter, legal, tabloid
  orientation         portrait (default), landscape, auto
  show-filename       true or false (default)
  show-scale          true (default) or false
  show-scale-message  true (default) or false
  show-grid           true or false (default)
  grid-size           1–100 mm (default 10)
  fill                true or false (default)
  fill-color          color name or #RRGGBB (default black)
  stroke              true (default) or false
  stroke-color        color name or #RRGGBB (default black)
  stroke-width        0–999 mm (default 0.35)
  add-meta-data       true (default) or false
  meta-data-title, meta-data-author, meta-data-subject, meta-data-keywords
                      Unicode document metadata

PDF preserves true millimeter scale; oversized models are clipped to the page.
Ruler ticks remain 10 mm apart regardless of grid-size.
Example: -O export-pdf/paper-size=letter -O export-pdf/show-grid=true

SVG export settings: -O export-svg/KEY=VALUE

  fill                true or false (default)
  fill-color          CSS color name or hex color (default white)
  stroke              true (default) or false
  stroke-color        CSS color name or hex color (default black)
  stroke-width        0–999 mm (default 0.35)

SVG bounds include the stroke and round outward to whole millimeters.
External paint-server URLs are not supported.
`;

function exportSetting(setting: string, pdf: PdfOptions, svg: SvgOptions): void {
  const equal = setting.indexOf("="), slash = setting.indexOf("/"), section = setting.slice(0, slash);
  if ((section !== "export-pdf" && section !== "export-svg") || equal < slash) throw new Error(`unsupported export setting '${setting}'`);
  const key = setting.slice(slash + 1, equal), value = setting.slice(equal + 1), style = section === "export-svg" ? svg : pdf;
  if (key === "fill" || key === "stroke") {
    if (value !== "true" && value !== "false") throw new Error(`export setting '${key}' requires true or false`);
    style[key] = value === "true";
    return;
  }
  if (key === "fill-color" || key === "stroke-color") {
    style[key === "fill-color" ? "fillColor" : "strokeColor"] = value;
    return;
  }
  if (key === "stroke-width") {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number) || number < 0 || number > 999) throw new Error(`export setting '${key}' requires a number between 0 and 999`);
    style.strokeWidth = number;
    return;
  }
  if (section !== "export-pdf") throw new Error(`unsupported export setting '${key}'`);
  const booleans = { "show-filename": "showFilename", "show-scale": "showScale", "show-scale-message": "showScaleMessage", "show-grid": "showGrid", "add-meta-data": "addMetadata" } as const;
  const strings = { "meta-data-title": "title", "meta-data-author": "author", "meta-data-subject": "subject", "meta-data-keywords": "keywords" } as const;
  if (Object.hasOwn(booleans, key)) {
    if (value !== "true" && value !== "false") throw new Error(`export setting '${key}' requires true or false`);
    pdf[booleans[key as keyof typeof booleans]] = value === "true";
  } else if (Object.hasOwn(strings, key)) pdf[strings[key as keyof typeof strings]] = value;
  else if (key === "paper-size") {
    const papers = ["a6", "a5", "a4", "a3", "letter", "legal", "tabloid"] as const;
    if (!(papers as readonly string[]).includes(value)) throw new Error(`invalid export paper size '${value}'`);
    pdf.paperSize = value as typeof papers[number];
  } else if (key === "orientation") {
    if (value !== "portrait" && value !== "landscape" && value !== "auto") throw new Error(`invalid export orientation '${value}'`);
    pdf.orientation = value;
  } else if (key === "grid-size") {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number) || number < 1 || number > 100) throw new Error(`export setting '${key}' requires a number between 1 and 100`);
    pdf.gridSize = number;
  } else throw new Error(`unsupported export setting '${key}'`);
}

export function parseAnimationSharding(value: string): readonly [number, number] {
  if (typeof value !== "string") throw new TypeError("animation sharding requires a shard/count string");
  const parts = value.split("/");
  if (parts.length !== 2 || parts.some(part => !part || [...part].some(character => character < "0" || character > "9")))
    throw new Error("animation sharding requires two positive integers: shard/count");
  const shard = Number(parts[0]), count = Number(parts[1]);
  if (!Number.isSafeInteger(shard) || !Number.isSafeInteger(count) || shard < 1 || shard > count)
    throw new RangeError("animation sharding requires safe integers with 1 <= shard <= count");
  return [shard, count];
}

export function parseArguments(args: readonly string[]): Arguments {
  const result: Arguments = { input: "-", outputs: [], defines: [], width: 800, height: 600, quiet: false, hardwarnings: false, help: false, version: false, helpExport: false, pdf: {}, svg: {} };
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
    else if (!end && (name === "-O" || name === "--O")) exportSetting(value(), result.pdf, result.svg);
    else if (!end && arg.startsWith("-O") && arg.length > 2) exportSetting(arg.slice(2), result.pdf, result.svg);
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
    } else if (!end && name === "--animate") {
      const text = value(), count = Number(text);
      if (!text.trim() || !Number.isSafeInteger(count) || count < 0) throw new Error("--animate requires a nonnegative safe integer");
      result.animationFrames = count;
    } else if (!end && name === "--animate-sharding") {
      result.animationSharding = parseAnimationSharding(value());
    } else if (!end && name === "--camera") {
      const camera = value().split(",").map(Number);
      if (![6, 7].includes(camera.length) || !camera.every(Number.isFinite) || camera.length === 7 && camera[6]! <= 0) throw new Error("--camera requires six finite coordinates or seven camera values with a positive distance");
      result.camera = camera;
    } else if (!end && name === "--projection") {
      const projection = value();
      if (!["o", "p", "orthographic", "perspective"].includes(projection)) throw new Error("--projection must be o or p");
      result.projection = projection === "o" || projection === "orthographic" ? "orthographic" : "perspective";
    } else if (!end && name === "--view") {
      const views = value().split(",").filter(Boolean);
      // Native accepts crosshairs here, but does not draw them in image exports.
      for (const view of views) if (!["edges", "axes", "scales", "crosshairs", "none"].includes(view)) throw new Error(`unsupported view '${view}'`);
      result.edges = views.includes("edges");
      result.axes = views.includes("axes");
      result.scales = views.includes("scales");
    } else if (!end && name === "--colorscheme") result.colorScheme = value();
    else if (!end && name === "--title") result.title = value();
    else if (!end && name === "-d") result.dependencies = value();
    else if (!end && name === "--summary") (result.summary ??= []).push(value());
    else if (!end && name === "--summary-file") {
      result.summaryFile = value();
      if (!result.summaryFile) throw new Error("summary filename must not be empty");
    }
    else if (!end && (arg === "--quiet" || arg === "-q")) result.quiet = true;
    else if (!end && arg === "--hardwarnings") result.hardwarnings = true;
    else if (!end && name === "--csglimit") {
      if (result.csgLimit !== undefined) throw new Error("--csglimit cannot be specified more than once");
      const text = value(), digits = text.startsWith("+") || text.startsWith("-") ? text.slice(1) : text;
      const limit = Number(text);
      if (!digits || [...digits].some(character => character < "0" || character > "9") || !Number.isSafeInteger(limit))
        throw new Error("--csglimit requires a safe integer");
      // Native converts negative values to an unsigned limit. The engine's
      // independent hard budgets are reached long before this effective ceiling.
      result.csgLimit = limit < 0 ? Number.MAX_SAFE_INTEGER : limit;
    }
    else if (!end && (name === "--check-parameters" || name === "--check-parameter-ranges")) {
      const key = name === "--check-parameters" ? "checkParameters" : "checkParameterRanges";
      if (result[key] !== undefined) throw new Error(`${name} cannot be specified more than once`);
      const setting = value();
      if (!setting) throw new Error(`${name} requires a value`);
      result[key] = !["false", "off", "0"].includes(setting.toLowerCase());
    }
    else if (!end && name === "--render") result.preview ??= false;
    else if (!end && name === "--preview") {
      const mode = equal >= 0 ? value() : args[i + 1] && !args[i + 1]!.startsWith("-") ? value() : undefined;
      if (mode === "") throw new Error("--preview requires a value after =");
      result.preview = mode === "throwntogether" ? mode : true;
    }
    else if (!end && arg === "--viewall") result.viewAll = true;
    else if (!end && arg === "--autocenter") result.autoCenter = true;
    else if (!end && (arg === "--help" || arg === "-h")) result.help = true;
    else if (!end && arg === "--help-export") result.helpExport = true;
    else if (!end && (arg === "--version" || arg === "-v")) result.version = true;
    else if (!end && arg.startsWith("-") && arg !== "-") throw new Error(`unknown option '${arg}'`);
    else { if (input) throw new Error("expected one input SCAD file"); result.input = arg; input = true; }
  }
  if (result.help || result.version || result.helpExport) return result;
  if (!outputs.length) throw new Error("an output is required; use -o FILE or -o - --export-format FORMAT");
  for (const filename of outputs) {
    let selected = (format ?? filename.slice(filename.lastIndexOf(".") + 1)).toLowerCase();
    if (selected === "stl") selected = "asciistl";
    else if (selected === "binstl") selected = "stl";
    if (!["stl", "asciistl", "off", "obj", "amf", "3mf", "wrl", "pov", "pdf", "svg", "dxf", "png", "html", "echo", "csg", "param", "ast"].includes(selected)) throw new Error(`unsupported export format '${selected}'`);
    if (!filename) throw new Error("output filename must not be empty");
    result.outputs.push({ filename, format: selected as OutputFormat });
  }
  return result;
}
