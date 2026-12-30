import packageMetadata from "../package.json" with { type: "json" };
import { diffHelp } from "./diff-information.js";
import type { CustomFormats } from "./custom-format.js";
import type { DisplayOptions } from "./diff-output.js";
import { ToolError } from "safe-bash-diff-engine/shared";
import { Pattern } from "safe-bash-regex-engine/text/regex";

export interface DiffFlags extends DisplayOptions {
  information?: string;
  palette?: string;
  format: "normal" | "unified" | "context" | "side" | "ed" | "forward-ed" | "rcs" | "ifdef" | "custom";
  lineFormats: Partial<Record<"old" | "new" | "unchanged", string>>;
  groupFormats: CustomFormats;
  whitespace: "exact" | "change" | "all";
  context: number;
  brief: boolean;
  recursive: boolean;
  newFile: boolean;
  unidirectionalNewFile: boolean;
  stripTrailingCr: boolean;
  ignoreFileNameCase: boolean;
  noDereference?: boolean;
  fromFile?: string;
  toFile?: string;
  labels: string[];
  files: string[];
  optionArgs: string[];
  ignoreCase: boolean;
  ignoreBlank: boolean;
  ignoreTrailing: boolean;
  ignoreTabs: boolean;
  ignorePatterns: Pattern[];
  functions: Pattern[];
  reportSame: boolean;
  text: boolean;
  paginate: boolean;
  excludes: { pattern: string; ignoreCase: boolean }[];
  excludeFiles: { path: string; ignoreCase: boolean }[];
  startingFile?: string;
}

const longOptions = [
  "--help",
  "--version",
  "--palette",
  "--line-format",
  "--old-line-format",
  "--new-line-format",
  "--unchanged-line-format",
  "--old-group-format",
  "--new-group-format",
  "--unchanged-group-format",
  "--changed-group-format",
  "--brief",
  "--recursive",
  "--new-file",
  "--unidirectional-new-file",
  "--strip-trailing-cr",
  "--no-dereference",
  "--ignore-file-name-case",
  "--no-ignore-file-name-case",
  "--ignore-case",
  "--ignore-blank-lines",
  "--ignore-trailing-space",
  "--ignore-tab-expansion",
  "--report-identical-files",
  "--text",
  "--binary",
  "--minimal",
  "--side-by-side",
  "--ed",
  "--forward-ed",
  "--rcs",
  "--expand-tabs",
  "--initial-tab",
  "--left-column",
  "--suppress-common-lines",
  "--paginate",
  "--color",
  "--show-c-function",
  "--width",
  "--ifdef",
  "--ignore-matching-lines",
  "--show-function-line",
  "--exclude",
  "--exclude-from",
  "--starting-file",
  "--from-file",
  "--to-file",
  "--ignore-all-space",
  "--ignore-space-change",
  "--normal",
  "--unified",
  "--context",
  "--label",
  "--tabsize",
  "--suppress-blank-empty",
  "--horizon-lines",
  "--speed-large-files",
];

function contextLength(value: string): number {
  if (!/^(?:[ \t\n\v\f\r]*[+-]?\d+)?$/u.test(value) || Number(value) < 0) {
    throw new ToolError(`invalid context length: ${value}`);
  }
  return Math.min(Number(value), Number.MAX_SAFE_INTEGER);
}

export function flags(args: readonly string[], allowSingleFile = false, env: Readonly<Record<string, string | undefined>> = {}): DiffFlags {
  const ctype = env.LC_ALL || env.LC_CTYPE || env.LANG || "C";
  const collate = env.LC_ALL || env.LC_COLLATE || env.LANG || "C";
  const result: DiffFlags = { cLocale: ctype === "C" || ctype === "POSIX", format: "normal", lineFormats: {}, groupFormats: {}, whitespace: "exact", context: 0, brief: false, recursive: false, newFile: false, unidirectionalNewFile: false, stripTrailingCr: false, ignoreFileNameCase: false, labels: [], files: [], optionArgs: [], ignoreCase: false, ignoreBlank: false, ignoreTrailing: false, ignoreTabs: false, ignorePatterns: [], functions: [], reportSame: false, text: false, paginate: false, excludes: [], excludeFiles: [], width: 130, tabsize: 8, suppressBlankEmpty: false, expand: false, initialTab: false, leftColumn: false, suppressCommon: false, symbol: "" };
  let selectedFormat: DiffFlags["format"] | undefined;
  const selectFormat = (format: DiffFlags["format"]) => {
    if (selectedFormat !== undefined && selectedFormat !== format) throw new ToolError("conflicting output format options");
    selectedFormat = result.format = format;
  };
  let explicitWidth: number | undefined;
  let legacyContext = -1;
  let previousDigit = false;
  const selectContext = (format: "unified" | "context", width: number, explicit: boolean) => {
    selectFormat(format);
    if (explicit) {
      if (explicitWidth !== undefined && explicitWidth !== width) throw new ToolError("conflicting output style options");
      explicitWidth = width;
    }
    result.context = explicitWidth ?? width;
  };
  let operands = false;
  for (let index = 0; index < args.length; index++) {
    let arg = args[index]!;
    if (!operands && arg.startsWith("--") && arg !== "--") {
      const equal = arg.indexOf("=");
      const name = equal < 0 ? arg : arg.slice(0, equal);
      if (!longOptions.includes(name)) {
        const matches = longOptions.filter(option => option.startsWith(name));
        if (matches.length > 1) throw new ToolError(`ambiguous option: ${name}`);
        if (matches.length === 1) arg = matches[0]! + (equal < 0 ? "" : arg.slice(equal));
      }
    }
    const optionStart = index;
    const isOption = !operands && arg !== "-" && arg.startsWith("-");
    if (!operands && arg.startsWith("--")) previousDigit = false;
    const value = (attached: string | undefined, name: string) => {
      const next = attached ?? args[++index];
      if (next === undefined) throw new ToolError(`${name} requires an argument`);
      return next;
    };
    if (operands || arg === "-" || !arg.startsWith("-")) result.files.push(arg);
    else if (arg === "--") operands = true;
    else if (["--line-format", "--old-line-format", "--new-line-format", "--unchanged-line-format", "--old-group-format", "--new-group-format", "--unchanged-group-format", "--changed-group-format"].some(name => arg === name || arg.startsWith(`${name}=`))) {
      const equal = arg.indexOf("=");
      const name = equal < 0 ? arg : arg.slice(0, equal);
      const parameter = value(equal < 0 ? undefined : arg.slice(equal + 1), name);
      selectFormat("custom");
      const formats: CustomFormats = name.endsWith("-group-format") ? result.groupFormats : result.lineFormats;
      const kinds = name === "--line-format" ? ["old", "new", "unchanged"] as const
        : [name.slice(2, name.indexOf("-", 2)) as keyof CustomFormats];
      for (const kind of kinds) {
        const previous = formats[kind];
        if (previous !== undefined && previous !== parameter) throw new ToolError(`conflicting ${name} option value '${parameter}'`);
        formats[kind] = parameter;
      }
    }
    else if (arg === "--help" || arg === "--version") {
      result.information = arg === "--help" ? diffHelp : `diff (Safe Bash) ${packageMetadata.version}\n`;
      return result;
    }
    else if (arg === "--palette" || arg.startsWith("--palette=")) result.palette = value(arg === "--palette" ? undefined : arg.slice(10), "--palette");
    else if (arg === "--brief") result.brief = true;
    else if (arg === "--recursive") result.recursive = true;
    else if (arg === "--new-file") result.newFile = true;
    else if (arg === "--unidirectional-new-file") result.unidirectionalNewFile = true;
    else if (arg === "--strip-trailing-cr") result.stripTrailingCr = true;
    else if (arg === "--no-dereference") result.noDereference = true;
    else if (arg === "--ignore-file-name-case") result.ignoreFileNameCase = true;
    else if (arg === "--no-ignore-file-name-case") result.ignoreFileNameCase = false;
    else if (arg === "--ignore-case") result.ignoreCase = true;
    else if (arg === "--ignore-blank-lines") result.ignoreBlank = true;
    else if (arg === "--ignore-trailing-space") result.ignoreTrailing = true;
    else if (arg === "--ignore-tab-expansion") result.ignoreTabs = true;
    else if (arg === "--report-identical-files") result.reportSame = true;
    else if (arg === "--text") result.text = true;
    else if (arg === "--binary") { /* Filesystem I/O already preserves bytes. */ }
    else if (arg === "--suppress-blank-empty") result.suppressBlankEmpty = true;
    else if (arg === "--speed-large-files") { /* Keep the bounded comparison algorithm. */ }
    else if (arg === "--minimal") { /* The bounded LCS already minimizes edits. */ }
    else if (arg === "--side-by-side") selectFormat("side");
    else if (arg === "--ed") selectFormat("ed");
    else if (arg === "--forward-ed") selectFormat("forward-ed");
    else if (arg === "--rcs") selectFormat("rcs");
    else if (arg === "--expand-tabs") result.expand = true;
    else if (arg === "--initial-tab") result.initialTab = true;
    else if (arg === "--left-column") result.leftColumn = true;
    else if (arg === "--suppress-common-lines") result.suppressCommon = true;
    else if (arg === "--paginate") result.paginate = true;
    else if (arg === "--color" || arg.startsWith("--color=")) {
      const mode = arg === "--color" ? "auto" : arg.slice(8);
      if (mode !== "auto" && mode !== "always" && mode !== "never" && mode !== "none") throw new ToolError(`invalid color: ${mode}`);
      // Command sinks are byte streams, with no terminal capability.
      result.color = mode === "always";
    }
    else if (arg === "--show-c-function") result.functions.push(new Pattern("^[A-Za-z_$]", false, false, "sed", "", {}, ctype !== "C" && ctype !== "POSIX", collate));
    else if (["--tabsize", "--horizon-lines", "--width", "--ifdef", "--ignore-matching-lines", "--show-function-line", "--exclude", "--exclude-from", "--starting-file", "--from-file", "--to-file"].some(name => arg === name || arg.startsWith(`${name}=`))) {
      const equal = arg.indexOf("=");
      const name = equal < 0 ? arg : arg.slice(0, equal);
      const parameter = value(equal < 0 ? undefined : arg.slice(equal + 1), name);
      if (name === "--tabsize" || name === "--horizon-lines") {
        const number = contextLength(parameter);
        if (name === "--tabsize") {
          if (number < 1) throw new ToolError(`invalid tabsize: ${parameter}`);
          result.tabsize = number;
        }
        // Horizon length is a GNU search heuristic; bounded LCS stays minimal.
      }
      else if (name === "--width") result.width = outputWidth(parameter);
      else if (name === "--ifdef") { selectFormat("ifdef"); result.symbol = parameter; }
      else if (name === "--ignore-matching-lines") result.ignorePatterns.push(new Pattern(parameter, false, false, "sed", "", {}, ctype !== "C" && ctype !== "POSIX", collate));
      else if (name === "--show-function-line") result.functions.push(new Pattern(parameter, false, false, "sed", "", {}, ctype !== "C" && ctype !== "POSIX", collate));
      else if (name === "--exclude") result.excludes.push({ pattern: parameter, ignoreCase: result.ignoreFileNameCase });
      else if (name === "--exclude-from") result.excludeFiles.push({ path: parameter, ignoreCase: result.ignoreFileNameCase });
      else if (name === "--from-file") result.fromFile = parameter;
      else if (name === "--to-file") result.toFile = parameter;
      else result.startingFile = parameter;
    }
    else if (arg === "--ignore-all-space") result.whitespace = "all";
    else if (arg === "--ignore-space-change") { if (result.whitespace !== "all") result.whitespace = "change"; }
    else if (arg === "--normal") selectFormat("normal");
    else if (arg === "--unified") selectContext("unified", 3, false);
    else if (arg.startsWith("--unified=")) selectContext("unified", contextLength(arg.slice(10)), true);
    else if (arg === "--context") selectContext("context", 3, false);
    else if (arg.startsWith("--context=")) selectContext("context", contextLength(arg.slice(10)), true);
    else if (arg === "--label" || arg.startsWith("--label=")) result.labels.push(value(arg.includes("=") ? arg.slice(8) : undefined, "--label"));
    else if (arg.startsWith("--")) throw new ToolError(`unsupported option: ${arg}`);
    else {
      for (let offset = 1; offset < arg.length; offset++) {
        const flag = arg[offset]!;
        if (/^\d$/u.test(flag)) {
          legacyContext = Math.min((previousDigit ? legacyContext : 0) * 10 + Number(flag), Number.MAX_SAFE_INTEGER);
          previousDigit = true;
          continue;
        }
        previousDigit = false;
        if (flag === "v") { result.information = `diff (Safe Bash) ${packageMetadata.version}\n`; return result; }
        else if (flag === "u") selectContext("unified", 3, false);
        else if (flag === "c") selectContext("context", 3, false);
        else if (flag === "q") result.brief = true;
        else if (flag === "r") result.recursive = true;
        else if (flag === "N") result.newFile = true;
        else if (flag === "P") result.unidirectionalNewFile = true;
        else if (flag === "i") result.ignoreCase = true;
        else if (flag === "B") result.ignoreBlank = true;
        else if (flag === "Z") result.ignoreTrailing = true;
        else if (flag === "E") result.ignoreTabs = true;
        else if (flag === "s") result.reportSame = true;
        else if (flag === "a") result.text = true;
        else if (flag === "H") { /* Keep the bounded comparison algorithm. */ }
        else if (flag === "d") { /* LCS minimizes the edit count. */ }
        else if (flag === "y") selectFormat("side");
        else if (flag === "e") selectFormat("ed");
        else if (flag === "f") selectFormat("forward-ed");
        else if (flag === "n") selectFormat("rcs");
        else if (flag === "t") result.expand = true;
        else if (flag === "T") result.initialTab = true;
        else if (flag === "l") result.paginate = true;
        else if (flag === "p") result.functions.push(new Pattern("^[A-Za-z_$]", false, false, "sed", "", {}, ctype !== "C" && ctype !== "POSIX", collate));
        else if (flag === "w") result.whitespace = "all";
        else if (flag === "b") { if (result.whitespace !== "all") result.whitespace = "change"; }
        else if ("UCLWDIFxXS".includes(flag)) {
          const parameter = value(arg.slice(offset + 1) || undefined, `-${flag}`);
          if (flag === "U") selectContext("unified", contextLength(parameter), true);
          else if (flag === "C") selectContext("context", contextLength(parameter), true);
          else if (flag === "L") result.labels.push(parameter);
          else if (flag === "W") result.width = outputWidth(parameter);
          else if (flag === "D") { selectFormat("ifdef"); result.symbol = parameter; }
          else if (flag === "I") result.ignorePatterns.push(new Pattern(parameter, false, false, "sed", "", {}, ctype !== "C" && ctype !== "POSIX", collate));
          else if (flag === "F") result.functions.push(new Pattern(parameter, false, false, "sed", "", {}, ctype !== "C" && ctype !== "POSIX", collate));
          else if (flag === "x") result.excludes.push({ pattern: parameter, ignoreCase: result.ignoreFileNameCase });
          else if (flag === "X") result.excludeFiles.push({ path: parameter, ignoreCase: result.ignoreFileNameCase });
          else result.startingFile = parameter;
          break;
        } else throw new ToolError(`unsupported option: -${flag}`);
      }
    }
    if (isOption) result.optionArgs.push(...args.slice(optionStart, index + 1));
  }
  if (selectedFormat === undefined && result.functions.length) { result.format = "context"; result.context = Math.max(3, result.context); }
  if (legacyContext >= 0 && (result.format === "unified" || result.format === "context")) {
    result.context = explicitWidth !== undefined ? Math.max(result.context, legacyContext) : legacyContext;
  }
  if (result.fromFile !== undefined && result.toFile !== undefined) throw new ToolError("--from-file and --to-file may not both be specified");
  const multiple = result.fromFile !== undefined || result.toFile !== undefined;
  if (multiple ? result.files.length === 0 : result.files.length !== 2 && !(allowSingleFile && result.files.length === 1)) throw new ToolError(multiple ? "expected at least one file or directory" : "expected two files or directories");
  if (result.labels.length > 2) throw new ToolError("at most two labels are supported");
  for (const name of [...result.files, ...[result.fromFile, result.toFile].filter(name => name !== undefined)]) {
    if (!name || name.includes("\0")) throw new ToolError("empty filenames or NUL bytes in filenames/labels are unsupported");
  }
  for (const label of result.labels) {
    if (label.includes("\0")) throw new ToolError("empty filenames or NUL bytes in filenames/labels are unsupported");
  }
  // GNU -Z takes precedence over -E: nontrailing tabs remain significant.
  if (result.ignoreTrailing) result.ignoreTabs = false;
  return result;
}

function outputWidth(value: string): number {
  const width = contextLength(value);
  if (width < 1) throw new ToolError(`invalid width: ${value}`);
  return width;
}
