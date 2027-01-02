export type VegaCommandName = "vega" | "vg2svg" | "vg2png" | "vg2pdf";
export type VegaOutputFormat = "svg" | "png" | "pdf" | "html";

export interface Arguments {
  input: string;
  output: string;
  format: VegaOutputFormat;
  config?: string;
  numberLocale?: string;
  timeLocale?: string;
  baseURL?: string;
  scale?: number;
  ppi?: number;
  seed?: number;
  loglevel?: "error" | "warn" | "info" | "debug";
  style?: "native" | "default" | "light" | "dark" | "forest" | "neutral" | "base" | "handwritten" | "sketch";
  header: boolean;
  test: boolean;
  help: boolean;
  version: boolean;
}

export function parseArguments(name: VegaCommandName, argv: readonly string[]): Arguments {
  const args: Arguments = { input: "-", output: "-", format: name === "vg2png" ? "png" : name === "vg2pdf" ? "pdf" : "svg", header: false, test: false, help: false, version: false };
  const positional: string[] = [];
  const tokens = [...argv];
  let explicitInput = false, explicitOutput = false, explicitFormat = false;
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i]!;
    if (raw === "--") { positional.push(...tokens.slice(i + 1)); break; }
    if (!raw.startsWith("-") || raw === "-") { positional.push(raw); continue; }
    const equals = raw.indexOf("=");
    let option = equals < 0 ? raw : raw.slice(0, equals), inline = equals < 0 ? undefined : raw.slice(equals + 1);
    if (!option.startsWith("--") && option.length > 2) {
      inline = raw.slice(2); option = raw.slice(0, 2);
      if (option === "-h") { tokens.splice(i + 1, 0, `-${inline}`); inline = undefined; }
    }
    if (["--no-header", "--no-test", "--no-help", "--no-version"].includes(option)) { option = `--${option.slice(5)}`; inline = "false"; }
    const value = (): string => {
      const value = inline ?? tokens[++i];
      if (value === undefined || value === "" || value.startsWith("--")) throw new Error(`${option} requires a value`);
      return value;
    };
    const number = (positive: boolean): number => {
      const result = Number(value());
      if (!Number.isFinite(result) || (positive && result <= 0)) throw new Error(`${option} requires a ${positive ? "positive " : ""}finite number`);
      return result;
    };
    const boolean = (): boolean => {
      if (inline === undefined && (tokens[i + 1] === "true" || tokens[i + 1] === "false")) inline = tokens[++i];
      if (inline === undefined || inline === "true") return true;
      if (inline === "false") return false;
      throw new Error(`${option} requires true or false`);
    };
    switch (option) {
      case "--help": args.help = boolean(); break;
      case "--version": args.version = boolean(); break;
      case "-h": case "--header": args.header = boolean(); break;
      case "--test": args.test = boolean(); break;
      case "-b": case "--base": args.baseURL = value(); break;
      case "-c": case "--config": args.config = value(); break;
      case "-f": case "--format": args.numberLocale = value(); break;
      case "-t": case "--timeFormat": args.timeLocale = value(); break;
      case "-s": case "--scale": args.scale = number(true); break;
      case "--ppi": args.ppi = number(true); break;
      case "--seed": args.seed = number(false); break;
      case "--style": {
        const style = value();
        if (style !== "native" && style !== "default" && style !== "light" && style !== "dark" && style !== "forest" && style !== "neutral" && style !== "base" && style !== "handwritten" && style !== "sketch") throw new Error(`unsupported style: ${style}`);
        args.style = style; break;
      }
      case "-l": case "--loglevel": {
        const level = value().toLowerCase();
        if (level !== "error" && level !== "warn" && level !== "info" && level !== "debug") throw new Error(`invalid log level: ${level}`);
        args.loglevel = level; break;
      }
      case "-i": case "--input": args.input = value(); explicitInput = true; break;
      case "-o": case "--output": args.output = value(); explicitOutput = true; break;
      case "--output-format": {
        if (name !== "vega") throw new Error(`${name} has a fixed output format`);
        const format = value().toLowerCase();
        if (format !== "svg" && format !== "png" && format !== "pdf" && format !== "html") throw new Error(`unsupported output format: ${format}`);
        args.format = format; explicitFormat = true; break;
      }
      default: throw new Error(`unknown option: ${option}`);
    }
  }
  if (positional.length > 2) throw new Error("expected at most an input and an output file");
  if (positional[0] !== undefined) {
    if (explicitInput) throw new Error("input specified more than once");
    args.input = positional[0];
  }
  if (positional[1] !== undefined) {
    if (explicitOutput) throw new Error("output specified more than once");
    args.output = positional[1];
  }
  if (name === "vega" && !explicitFormat && args.output !== "-") {
    const extension = args.output.slice(args.output.lastIndexOf(".") + 1).toLowerCase();
    if (extension !== "svg" && extension !== "png" && extension !== "pdf" && extension !== "html") throw new Error("output format cannot be inferred; use --output-format");
    args.format = extension;
  }
  if (args.header && args.format !== "svg") throw new Error("--header is only valid for SVG output");
  if (args.ppi !== undefined && args.format !== "png") throw new Error("--ppi is only valid for PNG output");
  if (args.test && args.format !== "pdf") throw new Error("--test is only valid for PDF output");
  return args;
}

export function help(name: VegaCommandName): string {
  return `Usage: ${name} [options] [input.json|-] [output|-]
Render a Vega specification. Defaults to stdin and stdout.

  -i, --input FILE        Read a Vega JSON specification from SafeFS
  -o, --output FILE       Write the completed chart to SafeFS
${name === "vega" ? "      --output-format FMT  svg, png, pdf or html (inferred from output)\n" : ""}  -b, --base DIRECTORY    Base for data files (default: input directory)
  -c, --config FILE       Vega configuration JSON
  -f, --format FILE       Number format locale JSON
  -t, --timeFormat FILE   Date/time format locale JSON
  -s, --scale NUMBER      Output scale (default: 1)
      --seed NUMBER      Seed for reproducible random values
  -l, --loglevel LEVEL    error, warn, info or debug (default: warn)
      --style STYLE      native, default, light, dark, forest, neutral,
                         base, handwritten or sketch (default: native)
${name === "vega" || name === "vg2svg" ? "  -h, --header            Include XML header and SVG doctype (SVG only)\n" : ""}${name === "vega" || name === "vg2png" ? "      --ppi NUMBER       PNG resolution in pixels per inch (default: 72)\n" : ""}${name === "vega" || name === "vg2pdf" ? "      --test             Reproducible PDF metadata (PDF only)\n" : ""}      --help             Show this help
      --version          Show version

All files are read through SafeFS. Config and locale files must be JSON.
`;
}
