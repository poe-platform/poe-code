import {
  commandRuntimeIdentity,
  writeText,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

import { C_CATEGORIES, UTF8_CATEGORIES, US_CATEGORIES, type LocaleValue } from "./categories.js";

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
  -V, --version              Print program version
`;

const VERSION_TEXT = `locale (Sandbox VFS-ish/GNU libc) 2.39
`;

function effectiveLocaleForCategory(
  env: Readonly<Record<string, string | undefined>>,
  category: string,
  fallback: string
): { value: string; implied: boolean } {
  const lcAll = env.LC_ALL;
  if (lcAll !== undefined && lcAll !== "") {
    return { value: lcAll, implied: true };
  }
  const explicit = env[category];
  if (explicit !== undefined && explicit !== "") {
    return { value: explicit, implied: false };
  }
  const lang = env.LANG;
  if (lang !== undefined && lang !== "") {
    return { value: lang, implied: true };
  }
  return { value: fallback, implied: true };
}

function isUtf8Locale(locale: string): boolean {
  const upper = locale.toUpperCase();
  return upper.includes("UTF-8") || upper.includes("UTF8");
}

function getKeywordDatabase(
  locales: Readonly<Record<string, string | undefined>>
): Map<string, { category: string; value: LocaleValue }> {
  const keywords = new Map<string, { category: string; value: LocaleValue }>();
  for (const category of LC_CATEGORIES) {
    const locale = locales[category] ?? "C";
    const values = {
      ...C_CATEGORIES[category],
      ...(isUtf8Locale(locale) ? UTF8_CATEGORIES[category] : {}),
      ...(locale === "en_US.UTF-8" || locale === "en_US.utf8" ? US_CATEGORIES[category] : {}),
    };
    for (const [name, value] of Object.entries(values)) keywords.set(name, { category, value });
  }
  return keywords;
}

function formatValue(value: LocaleValue, quoted: boolean): string {
  if (Array.isArray(value)) {
    return value.map(item => quoted && typeof item === "string" ? `"${item}"` : item).join(";");
  }
  return quoted && typeof value === "string" ? `"${value}"` : String(value);
}

export function createLocaleCommand(options: LocaleCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  const sharedEncoder = new TextEncoder();
  const defaultLocale = options.defaultLocale ?? "C.UTF-8";
  const supportedLocales = options.locales ?? DEFAULT_SUPPORTED_LOCALES;
  const supportedCharmaps = options.charmaps ?? DEFAULT_SUPPORTED_CHARMAPS;

  return {
    name: "locale",
    description: "Get locale-specific information and supported locale set",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      let argBytes = 0;
      for (const arg of context.args) {
        argBytes += sharedEncoder.encode(arg).byteLength;
        if (argBytes > limits.maxArgumentBytes) {
          await writeText(context.stderr, "locale: argument budget exceeded\n");
          return { exitCode: 1 };
        }
      }

      const locales: Record<string, string | undefined> = {};
      for (const category of LC_CATEGORIES) {
        const locale = effectiveLocaleForCategory(context.env, category, defaultLocale).value;
        locales[category] = supportedLocales.includes(locale) ? locale : undefined;
      }
      for (const category of ["LC_CTYPE", "LC_MESSAGES"]) {
        if (locales[category] === undefined) {
          await writeText(context.stderr, `locale: Cannot set ${category} to default locale: No such file or directory\n`);
        }
      }

      let allLocales = false;
      let allCharmaps = false;
      let showCategoryName = false;
      let showKeywordName = false;
      let verbose = false;
      const operands: string[] = [];
      let endOfOptions = false;

      for (let i = 0; i < context.args.length; i++) {
        const arg = context.args[i]!;
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
          continue;
        }
        if (!endOfOptions && (arg === "--help" || arg === "-?")) {
          await writeText(context.stdout, HELP_TEXT);
          return { exitCode: 0 };
        }
        if (!endOfOptions && (arg === "--version" || arg === "-V")) {
          await writeText(context.stdout, VERSION_TEXT);
          return { exitCode: 0 };
        }
        if (!endOfOptions && arg.startsWith("--") && arg.length > 2) {
          switch (arg) {
            case "--all-locales":
              allLocales = true;
              break;
            case "--charmaps":
              allCharmaps = true;
              break;
            case "--category-name":
              showCategoryName = true;
              break;
            case "--keyword-name":
              showKeywordName = true;
              break;
            case "--verbose":
              verbose = true;
              break;
            default:
              await writeText(context.stderr, `locale: unrecognized option '${arg}'\n`);
              return { exitCode: 1 };
          }
          continue;
        }
        if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
          for (let j = 1; j < arg.length; j++) {
            const ch = arg[j]!;
            switch (ch) {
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
                await writeText(context.stderr, `locale: invalid option -- '${ch}'\n`);
                return { exitCode: 1 };
            }
          }
          continue;
        }
        operands.push(arg);
      }

      if (allLocales) {
        if (locales.LC_COLLATE === undefined) {
          await writeText(context.stderr, "locale: Cannot set LC_COLLATE to default locale: No such file or directory\n");
        }
        if (verbose) {
          const blocks = supportedLocales.map(loc => {
            const cs = isUtf8Locale(loc) ? "UTF-8" : "ANSI_X3.4-1968";
            return `locale: ${loc.padEnd(15, " ")} archive: /usr/lib/locale/locale-archive\n-------------------------------------------------------------------------------\n    title | ${loc} locale for Sandbox VFS-ish/GNU\n  codeset | ${cs}\n`;
          });
          await writeText(context.stdout, blocks.join("\n"));
        } else {
          await writeText(context.stdout, `${supportedLocales.join("\n")}\n`);
        }
        return { exitCode: 0 };
      }

      if (allCharmaps) {
        await writeText(context.stdout, `${supportedCharmaps.join("\n")}\n`);
        return { exitCode: 0 };
      }

      if (Object.values(locales).some(locale => locale === undefined)) {
        await writeText(context.stderr, "locale: Cannot set LC_ALL to default locale: No such file or directory\n");
        // glibc sets CTYPE and MESSAGES first; a failed LC_ALL leaves the rest at C.
        for (const category of LC_CATEGORIES) {
          if (category !== "LC_CTYPE" && category !== "LC_MESSAGES") locales[category] = "C";
        }
      }

      if (operands.length === 0) {
        const lang = context.env.LANG ?? defaultLocale;
        const lines: string[] = [`LANG=${lang}`];
        for (const cat of LC_CATEGORIES) {
          const eff = effectiveLocaleForCategory(context.env, cat, defaultLocale);
          lines.push(eff.implied ? `${cat}="${eff.value}"` : `${cat}=${eff.value}`);
        }
        lines.push(`LC_ALL=${context.env.LC_ALL ?? ""}`);
        await writeText(context.stdout, `${lines.join("\n")}\n`);
        return { exitCode: 0 };
      }

      const keywords = getKeywordDatabase(locales);
      const outLines: string[] = [];
      let exitCode = 0;

      for (const name of operands) {
        if (LC_CATEGORIES.includes(name)) {
          if (showCategoryName) outLines.push(name);
          for (const [kw, info] of keywords) {
            if (info.category !== name) continue;
            const value = formatValue(info.value, showKeywordName);
            outLines.push(showKeywordName ? `${kw}=${value}` : value);
          }
          continue;
        }
        const keyword = name === "codeset" ? "charmap" : name === "mb_cur_max" ? "ctype-mb-cur-max" : name;
        const kwInfo = keywords.get(keyword);
        if (!kwInfo) {
          await writeText(context.stderr, `locale: Cannot set LC_ALL to default locale: Unknown keyword '${name}'\n`);
          exitCode = 1;
          continue;
        }
        if (showCategoryName) outLines.push(kwInfo.category);
        const value = formatValue(kwInfo.value, showKeywordName);
        outLines.push(showKeywordName ? `${name}=${value}` : value);
      }

      if (outLines.length > 0) {
        await writeText(context.stdout, `${outLines.join("\n")}\n`);
      }
      return { exitCode };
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
