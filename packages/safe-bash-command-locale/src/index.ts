import {
  commandRuntimeIdentity,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

import { C_CATEGORIES, UTF8_CATEGORIES, US_CATEGORIES } from "./categories.js";
import { checkBudget, formatAssignment, formatValue, writeOutput } from "./output.js";

export interface LocaleLimits {
  readonly maxArgumentBytes: number;
}

export interface LocaleCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly locales?: readonly string[] | undefined;
  readonly charmaps?: readonly string[] | undefined;
  readonly defaultLocale?: string | undefined;
  readonly limits?: Partial<LocaleLimits> | undefined;
}

export type LocaleOptions = LocaleCommandsOptions;

export function settings(options: LocaleCommandsOptions = {}): LocaleLimits {
  const limits: LocaleLimits = {
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const DEFAULT_SUPPORTED_LOCALES = Object.freeze([
  "C",
  "C.utf8",
  "C.UTF-8",
  "POSIX",
  "en_US.utf8",
  "en_US.UTF-8",
  "UTF-8",
]);

const DEFAULT_SUPPORTED_CHARMAPS = Object.freeze([
  "ANSI_X3.4-1968",
  "ASCII",
  "ISO-8859-1",
  "UTF-8",
]);

const LC_CATEGORIES = Object.keys(C_CATEGORIES);

const HELP_TEXT = `Usage: locale [OPTION...] [NAME...]
Get locale-specific information for the Sandbox VFS-ish/GNU environment.

 System information:
  -a, --all-locales          Write names of available locales
  -m, --charmaps             Write names of available charmaps

 Modify output format:
  -c, --category-name        Write names of selected categories
  -k, --keyword-name         Write names of selected keywords
  -v, --verbose              Print more information
  -?, --help                 Give this help list
      --usage                Give a short usage message
  -V, --version              Print program version
`;

const USAGE_TEXT = `Usage: locale [-ckv?V] [--category-name] [--keyword-name] [--verbose] [--help]
            [--usage] [--version] NAME
  or:  locale [OPTION...] [-a|-m]
`;

const LONG_OPTIONS = [
  ["--all-locales", "a"],
  ["--charmaps", "m"],
  ["--category-name", "c"],
  ["--keyword-name", "k"],
  ["--verbose", "v"],
  ["--help", "?"],
  ["--usage", "usage"],
  ["--version", "V"],
] as const;

const VERSION_TEXT = `locale (Sandbox VFS-ish/GNU libc) 2.39
`;

function isUtf8Locale(locale: string, context: CommandContext): boolean {
  checkBudget(context);
  // Compare in place: configured names can be arbitrarily long.
  for (let i = 0; i + 3 < locale.length; i++) {
    if (i % 1024 === 0) checkBudget(context);
    if ((locale.charCodeAt(i) | 32) === 117
      && (locale.charCodeAt(i + 1) | 32) === 116
      && (locale.charCodeAt(i + 2) | 32) === 102
      && (locale[i + 3] === "8" || locale[i + 3] === "-" && locale[i + 4] === "8")) return true;
  }
  return false;
}

export function createLocaleCommand(options: LocaleCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  const defaultLocale = options.defaultLocale ?? "C.UTF-8";
  const supportedLocales = options.locales ?? DEFAULT_SUPPORTED_LOCALES;
  const supportedCharmaps = options.charmaps ?? DEFAULT_SUPPORTED_CHARMAPS;

  return {
    name: "locale",
    description: "Get locale-specific information and supported locale set",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      checkBudget(context);
      // Fixed category references and small output-fragment arrays; no operand copies.
      const releaseState = context.memoryBudget?.reserve(768);
      try {
        if (limits.maxArgumentBytes !== Infinity) {
          let remaining = limits.maxArgumentBytes;
          for (let a = 0; a < context.args.length; a++) {
            checkBudget(context);
            const arg = context.args[a]!;
            let nextCheck = 0;
            for (let i = 0; i < arg.length; i++) {
              if (i >= nextCheck) {
                checkBudget(context);
                nextCheck = i + 1024;
              }
              const point = arg.codePointAt(i)!;
              // Lone surrogates encode as the three-byte replacement character.
              remaining -= point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
              if (remaining < 0) {
                await writeOutput(context, context.stderr, ["locale: argument budget exceeded\n"]);
                return { exitCode: 1 };
              }
              if (point > 0xffff) i++;
            }
          }
        }

        const locales: Record<string, string | undefined> = {};
        for (const category of LC_CATEGORIES) {
          const locale = context.env.LC_ALL || context.env[category] || context.env.LANG || defaultLocale;
          for (let i = 0; i < supportedLocales.length; i++) {
            checkBudget(context);
            const supported = supportedLocales[i]!;
            if (supported.length !== locale.length) continue;
            let matches = true;
            for (let offset = 0; offset < locale.length; offset++) {
              if (offset % 1024 === 0) checkBudget(context);
              if (supported.charCodeAt(offset) !== locale.charCodeAt(offset)) {
                matches = false;
                break;
              }
            }
            if (matches) {
              locales[category] = locale;
              break;
            }
          }
        }
        for (const category of ["LC_CTYPE", "LC_MESSAGES"]) {
          if (locales[category] === undefined) {
            await writeOutput(context, context.stderr, ["locale: Cannot set ", category, " to default locale: No such file or directory\n"]);
          }
        }

        let allLocales = false;
        let allCharmaps = false;
        let showCategoryName = false;
        let showKeywordName = false;
        let verbose = false;
        let operandCount = 0;
        let endOfOptions = false;

        for (let i = 0; i < context.args.length; i++) {
          checkBudget(context);
          const arg = context.args[i]!;
          if (!endOfOptions && arg === "--") {
            endOfOptions = true;
            continue;
          }
          if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
            let flags = arg;
            let start = 1;
            if (arg.startsWith("--")) {
              let match: string | undefined;
              let ambiguous = false;
              // Compare against fixed option names without copying arbitrarily long arguments.
              for (const [name, flag] of LONG_OPTIONS) {
                if (name.startsWith(arg)) {
                  ambiguous ||= match !== undefined;
                  match = flag;
                }
              }
              if (ambiguous) {
                await writeOutput(context, context.stderr, (function* () {
                  yield "locale: option '";
                  yield arg;
                  yield "' is ambiguous; possibilities:";
                  for (const [name] of LONG_OPTIONS) {
                    if (name.startsWith(arg)) { yield " '"; yield name; yield "'"; }
                  }
                  yield "\n";
                })());
                return { exitCode: 64 };
              }
              if (match === undefined) {
                await writeOutput(context, context.stderr, ["locale: unrecognized option '", arg, "'\n"]);
                return { exitCode: 64 };
              }
              if (match === "usage") {
                await writeOutput(context, context.stdout, [USAGE_TEXT]);
                return { exitCode: 0 };
              }
              flags = match;
              start = 0;
            }
            for (let j = start; j < flags.length; j++) {
              if ((j - start) % 1024 === 0) checkBudget(context);
              const ch = flags[j]!;
              switch (ch) {
                case "?":
                  await writeOutput(context, context.stdout, [HELP_TEXT]);
                  return { exitCode: 0 };
                case "V":
                  await writeOutput(context, context.stdout, [VERSION_TEXT]);
                  return { exitCode: 0 };
                case "a":
                  allLocales = true;
                  break;
                case "m":
                  allCharmaps = true;
                  break;
                case "c":
                  showCategoryName = true;
                  break;
                case "k":
                  showKeywordName = true;
                  break;
                case "v":
                  verbose = true;
                  break;
                default:
                  await writeOutput(context, context.stderr, ["locale: invalid option -- '", ch, "'\n"]);
                  return { exitCode: 64 };
              }
            }
            continue;
          }
          operandCount++;
        }

        if (allLocales || allCharmaps) {
          if (allLocales && locales.LC_COLLATE === undefined) {
            await writeOutput(context, context.stderr, ["locale: Cannot set LC_COLLATE to default locale: No such file or directory\n"]);
          }
          await writeOutput(context, context.stdout, (function* () {
            const names = allLocales ? supportedLocales : supportedCharmaps;
            if (allLocales && verbose) {
              let first = true;
              for (let i = 0; i < names.length; i++) {
                checkBudget(context);
                const name = names[i]!;
                if (!first) yield "\n";
                first = false;
                yield "locale: ";
                yield name;
                if (name.length < 15) yield " ".repeat(15 - name.length);
                yield " profile: virtual\n-------------------------------------------------------------------------------\n";
                const utf8 = isUtf8Locale(name, context);
                for (const key in C_CATEGORIES.LC_IDENTIFICATION) {
                  if (key === "category" || key === "identification-codeset") continue;
                  const value = (utf8 ? UTF8_CATEGORIES.LC_IDENTIFICATION?.[key] : undefined)
                    ?? C_CATEGORIES.LC_IDENTIFICATION[key];
                  if (typeof value !== "string" || value === "") continue;
                  yield (key === "tel" ? "telephone" : key).padStart(9);
                  yield " | ";
                  yield value;
                  yield "\n";
                }
                yield "  codeset | ";
                yield utf8 ? "UTF-8" : "ANSI_X3.4-1968";
                yield "\n";
              }
            } else {
              for (let i = 0; i < names.length; i++) {
                checkBudget(context);
                const name = names[i]!;
                yield name;
                yield "\n";
              }
              if (names.length === 0) yield "\n";
            }
          })());
          return { exitCode: 0 };
        }

        if (LC_CATEGORIES.some(category => locales[category] === undefined)) {
          await writeOutput(context, context.stderr, ["locale: Cannot set LC_ALL to default locale: No such file or directory\n"]);
          // glibc sets CTYPE and MESSAGES first; a failed LC_ALL leaves the rest at C.
          for (const category of LC_CATEGORIES) {
            if (category !== "LC_CTYPE" && category !== "LC_MESSAGES") locales[category] = "C";
          }
        }

        if (operandCount === 0 && !showCategoryName && !showKeywordName) {
          await writeOutput(context, context.stdout, (function* () {
            const lang = context.env.LANG ?? "";
            const lcAll = context.env.LC_ALL ?? "";
            yield* formatAssignment("LANG", lang, false);
            for (const category of LC_CATEGORIES) {
              const explicit = context.env[category];
              const implied = lcAll !== "" || explicit === undefined;
              yield* formatAssignment(category, implied ? lcAll || lang || "POSIX" : explicit, implied);
            }
            yield* formatAssignment("LC_ALL", lcAll, false);
          })());
          return { exitCode: 0 };
        }

        const utf8Categories: Record<string, boolean> = {};
        let unknownName: string | undefined;
        await writeOutput(context, context.stdout, (function* () {
          // Scan borrowed arguments again now that all formatting switches are known.
          let endOfOptions = false;
          for (let i = 0; i < context.args.length; i++) {
            checkBudget(context);
            const name = context.args[i]!;
            if (!endOfOptions && name === "--") {
              endOfOptions = true;
              continue;
            }
            if (!endOfOptions && name.startsWith("-") && name.length > 1) continue;
            const wholeCategory = LC_CATEGORIES.includes(name);
            const keyword = name === "codeset" ? "charmap" : name === "mb_cur_max" ? "ctype-mb-cur-max" : name;
            const category = wholeCategory ? name : LC_CATEGORIES.find(category => {
              for (const key in C_CATEGORIES[category]) if (key === keyword) return true;
              return false;
            });
            if (!category) {
              unknownName = name;
              break;
            }
            if (showCategoryName) { yield category; yield "\n"; }
            const locale = locales[category] ?? "C";
            const utf8 = utf8Categories[category] ??= isUtf8Locale(locale, context);
            const us = locale === "en_US.UTF-8" || locale === "en_US.utf8";
            for (const key in C_CATEGORIES[category]) {
              if (!wholeCategory && key !== keyword) continue;
              if (showKeywordName) { yield wholeCategory ? key : name; yield "="; }
              const value = (us ? US_CATEGORIES[category]?.[key] : undefined)
                ?? (utf8 ? UTF8_CATEGORIES[category]?.[key] : undefined)
                ?? C_CATEGORIES[category]![key]!;
              yield* formatValue(value, showKeywordName);
              yield "\n";
            }
          }
        })());
        if (unknownName !== undefined) {
          await writeOutput(context, context.stderr, ['locale: unknown name "', unknownName, '"\n']);
        }
        return { exitCode: unknownName === undefined ? 0 : 1 };
      } finally {
        releaseState?.();
      }
    },
  };
}

export function createLocaleCommands(options: LocaleCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createLocaleCommand(options)]);
}

export function localeCommands(options: LocaleCommandsOptions = {}): VirtualShellPlugin {
  const commands = createLocaleCommands(options);
  return {
    name: "locale-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) {
            throw new Error(`Command already registered: ${command.name}`);
          }
        }
      }
      for (const command of commands) {
        host.commands.register(command, { replace: options.replace ?? false });
      }
    },
  };
}
