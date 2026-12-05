import type { XmlElement } from "@poe-code/safe-fs/xml";
import { SsconvertError } from "../contracts.js";
import { dateLocales } from "../formatting/date-locale.js";
import { odfEncryptionNamespace, odfNamespaces } from "./odf-write-support.js";

const urn = "urn:oasis:names:tc:opendocument:xmlns:";
const style = [odfNamespaces.style!, "http://openoffice.org/2000/style"];
const numberNs = [odfNamespaces.number!, "http://openoffice.org/2000/datastyle"];
function attr(node: XmlElement | undefined, name: string, ns: readonly string[]): string | undefined {
  return node?.attributes.find(a => a.localName === name && ns.includes(a.namespace))?.value;
}
function children(node: XmlElement | undefined, name: string, ns: readonly string[]): XmlElement[] {
  return node?.children.filter(c => c.localName === name && ns.includes(c.namespace)) ?? [];
}
function integer(value: string | undefined, fallback = 1): number {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new SsconvertError("io", "E Invalid OpenDocument: invalid repeat/span count");
  return result;
}

/** Index ODF styles and lazily translate the number formats used by cells and chart axes. */
export function readOdfStyleDefinitions(roots: readonly XmlElement[], charge: (n?: number) => void) {
  const nodes = new Map<string, XmlElement>(), aliases = new Map<string, string>();
  const formatNodes = new Map<string, XmlElement>(), formats = new Map<string, string>();
  let defaultNode: XmlElement | undefined;
  for (const root of roots) for (const container of root.children) if (["styles", "automatic-styles"].includes(container.localName)) for (const node of container.children) {
    charge();
    const name = attr(node, "name", style), family = attr(node, "family", style);
    if (style.includes(node.namespace) && node.localName === "style" && name && family) {
      nodes.set(family + ":" + name, node);
      const display = attr(node, "display-name", style);
      if (display) aliases.set(family + ":" + display, family + ":" + name);
    }
    if (style.includes(node.namespace) && node.localName === "default-style" && family === "table-cell") defaultNode = node;
    if (numberNs.includes(node.namespace) && name) formatNodes.set(name, node);
  }
  // Resolve only formats used by cell or chart styles. Map targets supply one section,
  // not their own maps, so even cyclic map references stay bounded.
  const sections = new Map<string, string>();
  function section(name: string): string | undefined {
    const cached = sections.get(name); if (cached !== undefined) return cached;
    const node = formatNodes.get(name); if (!node) return undefined;
    const result = numberFormat(node, charge);
    sections.set(name, result); return result;
  }
  function resolveFormat(name: string): string | undefined {
    const cached = formats.get(name); if (cached !== undefined) return cached;
    const node = formatNodes.get(name); if (!node) return undefined;
    const mapped: string[] = [];
    for (const map of children(node, "map", style)) {
      charge();
      const condition = attr(map, "condition", style)?.trim();
      const target = section(attr(map, "apply-style-name", style) ?? "");
      if (!condition?.startsWith("value()") || target === undefined) continue;
      const comparison = condition.slice(7).trim();
      const operator = ["<=", ">=", "<>", "<", ">", "="].find(value => comparison.startsWith(value));
      const operand = operator ? comparison.slice(operator.length).trim() : "";
      if (!operator || !operand || !Number.isFinite(Number(operand))) continue;
      mapped.push(`[${operator}${Number(operand)}]${target}`);
    }
    // XLSX permits two conditions; a third numeric section is the fallback.
    if (mapped.length > 2) {
      // ODF's usual positive/negative/zero maps have an implicit text fallback.
      const maps = children(node, "map", style);
      if (mapped.length !== 3 || maps.some((map, index) => attr(map, "condition", style) !== ["value()>0", "value()<0", "value()=0"][index]))
        throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: more than two ODF number-format conditions");
      mapped.splice(0, 3, ...maps.map(map => section(attr(map, "apply-style-name", style)!)!));
    }
    const format = [...mapped, section(name)!].join(";");
    charge(format.length); formats.set(name, format); return format;
  }
  return { nodes, defaultNode, resolveFormat, resolve(name: string | undefined, family: string) {
    if (!name) return undefined;
    const key = family + ":" + name;
    return nodes.get(key) ?? nodes.get(aliases.get(key) ?? key);
  } };
}

function numberFormat(node: XmlElement, charge: (n?: number) => void): string {
  const color = attr(children(node, "text-properties", style)[0], "color",
    [urn + "xsl-fo-compatible:1.0", "http://www.w3.org/1999/XSL/Format"])?.toLowerCase();
  const colors: Readonly<Record<string, string>> = { "#000000": "Black", "#0000ff": "Blue", "#00ffff": "Cyan", "#00ff00": "Green",
    "#ff00ff": "Magenta", "#ff0000": "Red", "#ffffff": "White", "#ffff00": "Yellow" };
  let result = "";
  const elapsedUnit = attr(node, "truncate-on-overflow", numberNs) === "false"
    ? ["hours", "minutes", "seconds"].find(unit => node.children.some(child =>
      numberNs.includes(child.namespace) && child.localName === unit)) : undefined;
  for (const n of node.children) {
    charge(); if (!numberNs.includes(n.namespace) && !(n.namespace === odfEncryptionNamespace && n.localName === "text")) continue;
    const long = attr(n, "style", numberNs) === "long";
    if (n.localName === "text" || n.localName === "currency-symbol") {
      // An empty currency-symbol means the default currency in the supported
      // C/en_US runtime. Explicit symbols remain literal, including percent.
      const text = n.localName === "currency-symbol" ? n.text || "$" : n.text;
      const literal = (value: string) => '"' + value.split('"').join('""') + '"';
      result += node.localName === "percentage-style" && n.localName === "text"
        ? text.split("%").map(value => value ? literal(value) : "").join("%") : literal(text);
    }
    else if (n.localName === "number" || n.localName === "scientific-number") {
      const decimals = attr(n, "decimal-places", numberNs);
      const digits = integer(decimals, 0), minimum = integer(attr(n, "min-integer-digits", numberNs), 1);
      // A plain number with automatic precision is General, not an integer mask.
      // Keep explicit precision and decorated, grouped or padded formats intact.
      if (node.localName === "number-style" && n.localName === "number" && decimals === undefined && minimum === 1
        && attr(n, "grouping", numberNs) !== "true" && attr(n, "min-decimal-places", numberNs) === undefined
        && n.children.length === 0 && node.children.every(child => child === n || (!numberNs.includes(child.namespace)
          && !(child.namespace === odfEncryptionNamespace && child.localName === "text")))) {
        result += "General"; continue;
      }
      const requiredDecimals = Math.min(digits, integer(attr(n, "min-decimal-places", numberNs), digits));
      const interval = n.localName === "scientific-number" ? integer(attr(n, "exponent-interval", numberNs), 1) : 0;
      charge(digits + minimum + interval);
      let mask = (attr(n, "grouping", numberNs) === "true" ? "#,##" : "") + "#".repeat(Math.max(0, interval - minimum))
        + (minimum ? "0".repeat(minimum) : "#") + (digits ? "." + "0".repeat(requiredDecimals) + "#".repeat(digits - requiredDecimals) : "");
      if (n.localName === "scientific-number") {
        const exponentDigits = integer(attr(n, "min-exponent-digits", numberNs), 2);
        const exponent = attr(n, "exponent-lowercase", [odfEncryptionNamespace]) === "true" ? "e" : "E";
        charge(exponentDigits);
        const tokens = [...mask, exponent + (attr(n, "forced-exponent-sign", numberNs) === "false" ? "-" : "+"), ..."0".repeat(exponentDigits)];
        const point = tokens.indexOf(".");
        const boundary = point < 0 ? mask.length : point;
        const literals = new Map<number, string>();
        for (const embedded of children(n, "embedded-text", numberNs)) {
          charge(embedded.text.length + 1);
          const position = Number(attr(embedded, "position", numberNs));
          if (!Number.isSafeInteger(position)) continue;
          // Negative positions count decimal digits and the exponent token from
          // the decimal point; positive positions count integer digits backwards.
          let index = boundary;
          if (position < 0) index += -position - (point < 0 ? 1 : 0);
          else for (let remaining = position; index > 0 && remaining > 0;) {
            charge(); index--;
            if ("0#".includes(tokens[index]!)) remaining--;
          }
          if (index > tokens.length) continue;
          literals.set(index, (literals.get(index) ?? "") + embedded.text);
        }
        mask = "";
        for (let index = 0; index <= tokens.length; index++) {
          const literal = literals.get(index);
          if (literal) mask += '"' + literal.split('"').join('""') + '"';
          mask += tokens[index] ?? "";
        }
      }
      result += mask;
    } else if (n.localName === "fraction") {
      const whole = attr(n, "min-integer-digits", numberNs);
      const integers = integer(whole, 0), numerator = integer(attr(n, "min-numerator-digits", numberNs), 1);
      const denominator = integer(attr(n, "min-denominator-digits", numberNs), 1);
      const fixed = attr(n, "denominator-value", numberNs);
      charge(integers + numerator + denominator);
      result += (whole === undefined ? "" : (integers ? "0".repeat(integers) : "#") + " ")
        + "?".repeat(Math.max(1, numerator)) + "/" + (fixed === undefined ? "?".repeat(Math.max(1, denominator)) : String(integer(fixed)));
    } else if (n.localName === "day") result += long ? "dd" : "d";
    else if (n.localName === "month") result += attr(n, "textual", numberNs) === "true" ? long ? "mmmm" : "mmm" : long ? "mm" : "m";
    else if (n.localName === "year") result += long ? "yyyy" : "yy";
    else if (n.localName === "day-of-week") result += long ? "dddd" : "ddd";
    else if (["hours", "minutes", "seconds"].includes(n.localName)) {
      const unit = n.localName === "hours" ? "h" : n.localName === "minutes" ? "m" : "s";
      const token = long ? unit + unit : unit;
      result += n.localName === elapsedUnit ? "[" + (unit === "h" ? unit : token) + "]" : token;
      if (n.localName === "seconds") {
        const digits = integer(attr(n, "decimal-places", numberNs), 0);
        charge(digits); if (digits) result += "." + "0".repeat(digits);
      }
    }
    else if (n.localName === "am-pm") result += "AM/PM";
    else if (n.localName === "text-content") result += "@";
  }
  const language = attr(node, "language", numberNs), country = attr(node, "country", numberNs);
  if (node.localName === "date-style" && language && language !== "none") {
    const locale = Object.entries(dateLocales).find(([, locale]) => locale.language === language && (!country || locale.country === country));
    const tag = locale?.[0] ?? language + (country ? "-" + country : "");
    if (![...tag].every(c => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-".includes(c)))
      throw new SsconvertError("unsupported-feature", "Unsupported OpenDocument date locale");
    result = `[$-${tag}]` + result;
  }
  return (color && colors[color] ? `[${colors[color]}]` : "") + (result || "General");
}

