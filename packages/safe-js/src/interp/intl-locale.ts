import {localeScriptDirections} from "./intl-script-directions.js";
import {base,hourCycles} from "../intl-data/dist/datetimeformat.js";
import {localeNumberingSystems} from "../intl-data/dist/numberformat.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "./budget.js";
import { convertIntlOption, intlOptionsObject, readIntlProperty, type IntlOptionType, type IntlOptionState } from "./intl-options.js";
import { retainValues } from "./resources.js";
import type { PropertyOperationState } from "./property-operation-state.js";
import { objectToPrimitive, sandboxString, type PrimitiveConversionState } from "./string-coercion.js";
import type { SandboxCallContext, SandboxObject, SandboxValue } from "./values.js";

const NativeLocale = Intl.Locale;
const NativeDateTimeFormat = Intl.DateTimeFormat;
const nativeCanonicalLocales = Intl.getCanonicalLocales;
const supportedNumberingSystems = new Set(Intl.supportedValuesOf("numberingSystem"));
const nativeDescriptors = Object.getOwnPropertyDescriptors(NativeLocale.prototype);
const locales = new WeakMap<object, {native: Intl.Locale; tag: string}>();
const localeKeys: Readonly<Record<string, string>> = {
  calendar: "ca", collation: "co", firstDayOfWeek: "fw", hourCycle: "hc", caseFirst: "kf", numberingSystem: "nu"
};
const localeListKeys: Readonly<Record<string, string>> = {
  getCalendars: "ca", getCollations: "co", getHourCycles: "hc", getNumberingSystems: "nu"
};

export function isSandboxLocale(value: unknown): value is SandboxObject {
  return typeof value === "object" && value !== null && locales.has(value);
}

export function createSandboxLocale(tag: string): SandboxObject {
  const canonical = canonicalizeLocaleTag(tag);
  const native = new NativeLocale(canonical);
  const value = Object.create(null) as SandboxObject;
  locales.set(value, {native, tag: canonical});
  return value;
}

export function localeTag(value: unknown): string {
  if (!isSandboxLocale(value)) throw new TypeError("Intl.Locale requires a Locale receiver.");
  return locales.get(value)!.tag;
}

export function localeVariants(tag: string): string | undefined {
  const native = new NativeLocale(tag);
  const count = 1 + Number(native.script !== undefined) + Number(native.region !== undefined);
  return native.baseName.split("-").slice(count).join("-") || undefined;
}

// Only canonical primitive tags enter native ICU. Guest objects never do.
export function localeMember(value: unknown, name: string): SandboxValue {
  const tag = localeTag(value);
  if (name === "language") return tag.split("-", 1)[0];
  if (name === "variants") return localeVariants(tag);
  const extension = unicodeKeywords(tag);
  const keywords = extension.keywords;
  if (Object.hasOwn(localeKeys, name)) return keywords.get(localeKeys[name]);
  if (name === "numeric") return keywords.get("kn") === "" || keywords.get("kn") === "true";
  if (Object.hasOwn(localeListKeys, name)) {
    const keyword = keywords.get(localeListKeys[name]);
    if (keyword !== undefined) return [keyword];
  }
  let native = locales.get(value as object)!.native;
  if (name === "getNumberingSystems") {
    let selected = native.baseName;
    while (!Object.hasOwn(localeNumberingSystems, selected) && selected.includes("-"))
      selected = selected.slice(0, selected.lastIndexOf("-"));
    return Object.hasOwn(localeNumberingSystems, selected)
      ? localeNumberingSystems[selected].filter(system => supportedNumberingSystems.has(system)) : ["latn"];
  }
  if ((name === "getCalendars" || name === "getHourCycles" || name === "getWeekInfo") && native.region === undefined) {
    const region = subdivisionRegion(keywords.get("sd"));
    if (region !== undefined) native = new NativeLocale(tag, {region});
  }
  if (name === "getCalendars" || name === "getHourCycles" || name === "getWeekInfo") {
    const override = keywords.get("rg");
    const region = subdivisionRegion(override);
    // CLDR has world data for these queries and Latin American time data.
    // Other numeric macroregions have no entry, so retain the base-region fallback.
    if (region === "001" || region === "419" && name === "getHourCycles") {
      native = new NativeLocale(tag, {region});
    } else if (region !== undefined && !override!.startsWith(region.toLowerCase())) {
      extension.keywords.set("rg", `${region.toLowerCase()}zzzz`);
      const canonical = [...extension.parts.slice(0, extension.start + 1), ...extension.attributes,
        ...[...extension.keywords].flatMap(([key, value]) => value === "" ? [key] : [key, value]),
        ...extension.parts.slice(extension.end)].join("-");
      native = new NativeLocale(canonical, {region: native.region});
    }
  }
  if (name === "getTextInfo") {
    const script = native.script ?? native.maximize().script;
    return {direction: script === undefined ? undefined : localeScriptDirections[script]};
  }
  const descriptor = nativeDescriptors[name] ?? nativeDescriptors[name.slice(3, 4).toLowerCase() + name.slice(4)];
  const result = Reflect.apply(descriptor.get ?? descriptor.value, native, []);
  if (name === "getCalendars") return (result as string[]).filter(calendar => calendar !== "islamic" && calendar !== "islamic-rgsa");
  if (name === "maximize" || name === "minimize")
    return (result as Intl.Locale).baseName + tag.slice(native.baseName.length);
  if (name === "getWeekInfo") {
    const info = result as { firstDay: number; weekend: number[] };
    return { firstDay: info.firstDay, weekend: info.weekend };
  }
  return result as SandboxValue;
}

function subdivisionRegion(subdivision: string | undefined): string | undefined {
  if (subdivision === undefined) return undefined;
  const alphabetic = (character: string) => character >= "a" && character <= "z";
  const digit = (character: string) => character >= "0" && character <= "9";
  const prefix = [...subdivision.slice(0, 2)].every(alphabetic) ? 2 : 3;
  if (subdivision.length <= prefix || subdivision.length > prefix + 4 ||
      ![...subdivision.slice(0, prefix)].every(prefix === 2 ? alphabetic : digit) ||
      ![...subdivision.slice(prefix)].every(character => alphabetic(character) || digit(character))) return undefined;
  return new NativeLocale(`und-${subdivision.slice(0, prefix)}`).region;
}

function unicodeKeywords(tag: string): { parts: string[]; start: number; end: number; attributes: string[]; keywords: Map<string, string> } {
  const parts = tag.split("-");
  const privateUse = parts.indexOf("x");
  let start = parts.indexOf("u");
  if (privateUse !== -1 && start > privateUse) start = -1;
  let end = start === -1 ? (privateUse === -1 ? parts.length : privateUse) : start + 1;
  if (start !== -1) while (end < parts.length && parts[end].length !== 1) end++;
  const attributes: string[] = [];
  const keywords = new Map<string, string>();
  let index = start + 1;
  if (start !== -1) {
    while (index < end && parts[index].length > 2) attributes.push(parts[index++]);
    while (index < end) {
      const key = parts[index++];
      const values: string[] = [];
      while (index < end && parts[index].length > 2) values.push(parts[index++]);
      if (!keywords.has(key)) keywords.set(key, values.join("-"));
    }
  }
  return { parts, start, end, attributes, keywords };
}

// DateTimeFormat ignores unavailable calendars and overridden hour-cycle keywords.
// Intl.Locale itself still preserves explicitly supplied calendar keywords.
export function prepareDateTimeFormat(locales: string | string[], options: Record<string, unknown>): string[] {
  const prepared = (typeof locales === "string" ? [locales] : locales).map(tag => {
    const {parts, start, end, attributes, keywords} = unicodeKeywords(tag.toLowerCase());
    let changed = false;
    if (keywords.get("ca") === "islamic" || keywords.get("ca") === "islamic-rgsa") changed = keywords.delete("ca");
    if (options.hour12 !== undefined || options.hourCycle !== undefined && options.hourCycle !== keywords.get("hc"))
      changed = keywords.delete("hc") || changed;
    if (!changed) return tag;
    return [...parts.slice(0, start),
      ...(attributes.length || keywords.size ? ["u", ...attributes,
        ...[...keywords].flatMap(([key, value]) => value === "" ? [key] : [key, value])] : []),
      ...parts.slice(end)].join("-");
  });
  if (typeof options.hour12 === "boolean") {
    const resolved = new NativeDateTimeFormat(prepared,
      {localeMatcher: options.localeMatcher} as Intl.DateTimeFormatOptions).resolvedOptions();
    const selected = dateTimeFormatDataLocale(new NativeLocale(resolved.locale));
    if (selected !== undefined) {
      const data = hourCycles[selected]!;
      options.hourCycle = options.hour12 ? data.hourCycle12 : data.hourCycle24;
      delete options.hour12;
    }
  }
  return prepared;
}

export function dateTimeFormatDataLocale(locale: Intl.Locale): string | undefined {
  let selected = locale.baseName;
  if (!Object.hasOwn(base, selected)) {
    selected = locale.minimize().baseName;
    if (!Object.hasOwn(base, selected)) selected = locale.maximize().baseName;
  }
  while (!Object.hasOwn(base, selected) && selected.includes("-")) selected = selected.slice(0, selected.lastIndexOf("-"));
  return Object.hasOwn(base, selected) ? selected : undefined;
}

// UTS 35 Processing LocaleIds applies aliases per key. Some ICU versions
// incorrectly remove "yes" from every Unicode keyword, including unknown keys.
export function canonicalizeLocaleTag(tag: string): string {
  const canonical = nativeCanonicalLocales(tag)[0]!;
  const source = unicodeKeywords(tag.toLowerCase());
  const result = unicodeKeywords(canonical);
  let changed = false;
  for (const [key, value] of source.keywords) {
    if (value === "yes" && !["kb", "kc", "kh", "kk", "kn"].includes(key) && result.keywords.get(key) === "") {
      result.keywords.set(key, "yes");
      changed = true;
    }
  }
  if (!changed) return canonical;
  return [...result.parts.slice(0, result.start + 1), ...result.attributes,
    ...[...result.keywords].flatMap(([key, value]) => value === "" ? [key] : [key, value]),
    ...result.parts.slice(result.end)].join("-");
}

export const localeBaseOptions = ["language", "script", "region", "variants"] as const;
export const localeExtensionOptions: ReadonlyArray<readonly [string, string, IntlOptionType]> = [
  ["calendar", "ca", "unicodeType"], ["collation", "co", "unicodeType"],
  ["firstDayOfWeek", "fw", "unicodeType"], ["hourCycle", "hc", ["h11", "h12", "h23", "h24"]],
  ["caseFirst", "kf", ["upper", "lower", "false"]], ["numeric", "kn", "boolean"],
  ["numberingSystem", "nu", "unicodeType"]
];
export type LocaleTagState = {
  phase: string; index: number; cursor: number; tag?: string; options?: SandboxValue;
  base?: Record<string, string | undefined>; extensions?: Record<string, string>;
  current?: SandboxValue; conversion?: PrimitiveConversionState;
  property?: PropertyOperationState; option?: IntlOptionState;
};

export async function buildLocaleTag(input: SandboxValue, optionsInput: SandboxValue, budget: Budget, context?: SandboxCallContext,
  state: LocaleTagState = {phase: "init", index: 0, cursor: 0}): Promise<string> {
  const release = retainValues(budget, () => [input, optionsInput, state]);
  try {
    if (state.phase === "result") return budget.allocateString(state.tag!);
    if (state.phase === "init") {
      if (typeof input !== "string" && (typeof input !== "object" || input === null))
        throw new TypeError("Locale tag must be a string or object.");
      if (isSandboxLocale(input)) {
        state.tag = localeTag(input);
        state.phase = "options";
      } else {
        state.current = typeof input === "object" && input !== null ? await objectToPrimitive(
          input, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
        delete state.conversion;
        state.phase = "string";
      }
    }
    if (state.phase === "string") {
      try {state.tag = sandboxString(state.current, budget, context) as string;}
      catch (error) {
        if ((context?.reflectionFrame?.state as {tag?: LocaleTagState} | undefined)?.tag === state &&
            isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
      delete state.current;
      state.phase = "options";
    }
    if (state.phase === "options") {
      state.options = intlOptionsObject(optionsInput, budget);
      state.phase = "tag";
    }
    if (state.phase === "tag") {
      while (state.cursor < state.tag!.length) {budget.visitNode(); state.cursor++;}
      state.tag = canonicalizeLocaleTag(state.tag!);
      const native = new NativeLocale(state.tag);
      state.base = {language: state.tag.split("-", 1)[0], script: native.script, region: native.region, variants: localeVariants(state.tag)};
      state.cursor = 0;
      state.phase = "base-step";
    }
    while (state.phase.startsWith("base-")) {
      if (state.index === localeBaseOptions.length) {
        state.index = 0; state.extensions = Object.create(null); state.phase = "extension-step"; break;
      }
      const key = localeBaseOptions[state.index];
      if (state.phase === "base-step") {budget.visitNode(); state.phase = "base-get";}
      if (state.phase === "base-get") {
        state.current = await readIntlProperty(state.options, key, budget, context, state.property ??= {phase: "init"});
        delete state.property;
        state.phase = "base-convert";
      }
      if (state.current !== undefined) {
        const option = state.option ??= {cursor: 0};
        if (option.text === undefined) {
          if (!Object.hasOwn(option, "primitive")) {
            option.primitive = state.current !== null && typeof state.current === "object" ? await objectToPrimitive(
              state.current, budget, context, new Set(), "string", false,
              option.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : state.current;
            delete option.conversion;
          }
          try {option.text = sandboxString(option.primitive, budget, context) as string;}
          catch (error) {
            if ((context?.reflectionFrame?.state as {tag?: LocaleTagState} | undefined)?.tag === state &&
                isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
          delete option.primitive;
        }
        const text = option.text;
        while (option.cursor < text.length) {budget.visitNode(); option.cursor++;}
        if (key === "variants") {
          const parts = text.toLowerCase().split("-");
          if (new Set(parts).size !== parts.length || !parts.every(part =>
            (part.length >= 5 && part.length <= 8 || part.length === 4 && part[0] >= "0" && part[0] <= "9") &&
            [...part].every(char => char >= "a" && char <= "z" || char >= "0" && char <= "9")))
            throw new RangeError("Invalid variants option.");
        } else new NativeLocale("und", {[key]: text});
        state.base![key] = text;
      }
      delete state.current; delete state.option;
      state.index++; state.phase = "base-step";
    }
    while (state.index < localeExtensionOptions.length) {
      const [key, extensionKey, type] = localeExtensionOptions[state.index];
      if (state.phase === "extension-step") {budget.visitNode(); state.phase = "extension-get";}
      if (state.phase === "extension-get") {
        state.current = await readIntlProperty(state.options, key, budget, context, state.property ??= {phase: "init"});
        delete state.property;
        state.phase = key === "firstDayOfWeek" ? "weekday" : "extension-convert";
      }
      if (state.current !== undefined || state.phase === "weekday-string") {
        if (state.phase === "weekday") {
          state.current = state.current !== null && typeof state.current === "object" ? await objectToPrimitive(
            state.current, budget, context, new Set(), "string", false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : state.current;
          delete state.conversion;
          state.phase = "weekday-string";
        }
        if (state.phase === "weekday-string") {
          let text: string;
          try {text = sandboxString(state.current, budget, context) as string;}
          catch (error) {
            if ((context?.reflectionFrame?.state as {tag?: LocaleTagState} | undefined)?.tag === state &&
                isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
          const weekdays: Record<string, string> = {"0": "sun", "1": "mon", "2": "tue", "3": "wed", "4": "thu", "5": "fri", "6": "sat", "7": "sun"};
          state.current = Object.hasOwn(weekdays, text) ? weekdays[text] : text;
          delete state.conversion;
          state.phase = "extension-convert";
        }
        state.extensions![extensionKey] = String(await convertIntlOption(state.current, key, type, budget, context, undefined,
          state.option ??= {cursor: 0}));
      }
      delete state.current; delete state.option;
      state.index++; state.phase = "extension-step";
    }
    const native = new NativeLocale(state.tag!);
    const updated = Object.values(state.base!).filter(value => value !== undefined).join("-") + state.tag!.slice(native.baseName.length);
    const {parts, start, end, attributes, keywords} = unicodeKeywords(updated);
    for (const [key, value] of Object.entries(state.extensions!)) keywords.set(key, value);
    if (keywords.size > 0 || attributes.length > 0) {
      const sequence = ["u", ...attributes];
      for (const [key, value] of keywords) sequence.push(key, ...value.split("-").filter(Boolean));
      parts.splice(start === -1 ? end : start, start === -1 ? 0 : end - start, ...sequence);
    }
    state.tag = canonicalizeLocaleTag(parts.join("-"));
    delete state.options; delete state.base; delete state.extensions;
    state.index = 0;
    state.phase = "result";
    return budget.allocateString(state.tag);
  } catch (error) {
    if ((context?.reflectionFrame?.state as {tag?: LocaleTagState} | undefined)?.tag === state && state.phase === "result" &&
        isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}
