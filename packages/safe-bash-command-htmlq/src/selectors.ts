import { HtmlBudget, HtmlError, type HtmlNode, type HtmlOptions } from "./contracts.js";
import { getInternalHtmlNode, getPublicHtmlView, type FastMutableNode } from "./tree.js";
export const cssSpace = (c: string): boolean =>
  c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";
function asciiLower(s: string): string {
  let out = "",
    changed = false;
  for (let i = 0; i < s.length; i++) {
    const n = s.charCodeAt(i);
    if (n >= 65 && n <= 90) {
      if (!changed) out = s.slice(0, i);
      changed = true;
      out += String.fromCharCode(n + 32);
    } else if (changed) out += s[i];
  }
  return changed ? out : s;
}
// selectors 0.22.0 build.rs: HTML's default ASCII-insensitive attribute values.
const insensitiveHtmlAttributes = new Set([
  "accept", "accept-charset", "align", "alink", "axis", "bgcolor", "charset", "checked",
  "clear", "codetype", "color", "compact", "declare", "defer", "dir", "direction",
  "disabled", "enctype", "face", "frame", "hreflang", "http-equiv", "lang", "language",
  "link", "media", "method", "multiple", "nohref", "noresize", "noshade", "nowrap",
  "readonly", "rel", "rev", "rules", "scope", "scrolling", "selected", "shape", "target",
  "text", "type", "valign", "valuetype", "vlink"
]);
export type Test =
  | { kind: "type" | "id" | "class"; value: string; namespace?: "any" | "none" }
  | { kind: "attribute"; namespace: "any" | "none"; value: string; operator: string; expected: string; insensitive: boolean | "html" }
  | { kind: "pseudo"; value: string; a: number; b: number; negated?: Program };
export type Part = { tests: Test[]; relation: "" | " " | ">" | "+" | "~" };
export type Program = Part[][];
export class SelectorParser {
  private at = 0;
  constructor(
    private source: string,
    private budget: HtmlBudget
  ) {
    budget.bound("tokenBytes", source.length * 2);
    budget.charge("retainedBytes", source.length * 2);
  }
  fail(): never {
    throw new HtmlError("E_SELECTOR", "Invalid or unsupported CSS selector", this.at);
  }
  peek(): string {
    return this.source[this.at] ?? "";
  }
  take(): string {
    this.budget.charge("work", 1);
    return this.source[this.at++] ?? "";
  }
  comments(): boolean {
    const start = this.at;
    while (this.peek() === "/" && this.source[this.at + 1] === "*") {
      this.take();
      this.take();
      while (this.peek()) {
        if (this.take() === "*" && this.peek() === "/") {
          this.take();
          break;
        }
      }
    }
    return this.at !== start;
  }
  spaces(): boolean {
    let space = false;
    this.comments();
    while (this.peek() && cssSpace(this.peek())) {
      this.take();
      space = true;
      this.comments();
    }
    return space;
  }
  escapeWhitespace(): void {
    const c = this.take();
    if (c === "\r" && this.peek() === "\n") this.take();
  }
  identifier(): string {
    const first = this.peek(),
      second = this.source[this.at + 1] ?? "";
    const start = (c: string): boolean =>
      !!c &&
      (c === "_" ||
        c === "\0" ||
        c === "\\" ||
        (c >= "a" && c <= "z") ||
        (c >= "A" && c <= "Z") ||
        c.charCodeAt(0) >= 128);
    if (!start(first) && !(first === "-" && (second === "-" || start(second)))) this.fail();
    let out = "";
    while (this.peek()) {
      const c = this.peek();
      if (c === "\\") {
        this.take();
        let hex = "";
        while (hex.length < 6 && this.peek() && "0123456789abcdefABCDEF".includes(this.peek()))
          hex += this.take();
        if (hex) {
          const n = Number.parseInt(hex, 16);
          out += String.fromCodePoint(
            n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? 0xfffd : n
          );
          if (cssSpace(this.peek())) this.escapeWhitespace();
        } else {
          if (!this.peek() || this.peek() === "\n" || this.peek() === "\r" || this.peek() === "\f")
            this.fail();
          const escaped = this.take();
          out += escaped === "\0" ? "\ufffd" : escaped;
        }
      } else if (
        c === "-" ||
        c === "_" ||
        c === "\0" ||
        (c >= "a" && c <= "z") ||
        (c >= "A" && c <= "Z") ||
        (c >= "0" && c <= "9") ||
        c.charCodeAt(0) >= 128
      )
        out += this.take() === "\0" ? "\ufffd" : c;
      else break;
    }
    if (!out) this.fail();
    this.budget.charge("retainedBytes", out.length * 2);
    return out;
  }
  quoted(): string {
    const quote = this.take();
    let out = "";
    while (this.peek() && this.peek() !== quote) {
      if (this.peek() === "\\") {
        // Reuse CSS escape decoding, allowing punctuation in quoted strings.
        this.take();
        let hex = "";
        while (hex.length < 6 && this.peek() && "0123456789abcdefABCDEF".includes(this.peek()))
          hex += this.take();
        if (hex) {
          const n = Number.parseInt(hex, 16);
          out += String.fromCodePoint(
            n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? 0xfffd : n
          );
          if (cssSpace(this.peek())) this.escapeWhitespace();
        } else if (this.peek() === "\n" || this.peek() === "\r" || this.peek() === "\f")
          this.escapeWhitespace();
        else if (this.peek()) {
          const escaped = this.take();
          out += escaped === "\0" ? "\ufffd" : escaped;
        }
        else this.fail();
      } else {
        if (this.peek() === "\n" || this.peek() === "\r" || this.peek() === "\f") this.fail();
        const c = this.take();
        out += c === "\0" ? "\ufffd" : c;
      }
    }
    if (this.take() !== quote) this.fail();
    this.budget.charge("retainedBytes", out.length * 2);
    return out;
  }
  list(inNot = false): Program {
    const result: Program = [];
    do {
      this.spaces();
      const parts: Part[] = [];
      let relation: Part["relation"] = "";
      while (true) {
        this.budget.bound("depth", parts.length);
        const tests: Test[] = [];
        let c = this.peek();
        if (c === "*" || c === "|" || (c && !".#[:>,+~)".includes(c))) {
          let value = c === "*" ? this.take() : c === "|" ? "*" : this.identifier();
          let namespace: "any" | "none" | undefined;
          this.comments();
          if (this.peek() === "|") {
            this.take();
            this.comments();
            namespace = value === "*" && c === "|" ? "none" : value === "*" ? "any" : this.fail();
            value = this.peek() === "*" ? this.take() : this.identifier();
          }
          tests.push(namespace ? { kind: "type", value, namespace } : { kind: "type", value });
        }
        this.comments();
        while ((c = this.peek()) && ".#[:".includes(c)) {
          this.take();
          // A hash and its name form one token; other delimiters stand alone.
          if (c !== "#") this.comments();
          if (c === "." || c === "#")
            tests.push({ kind: c === "." ? "class" : "id", value: this.identifier() });
          else if (c === "[") {
            this.spaces();
            let namespace: "any" | "none" = "none";
            if (this.peek() === "*") {
              this.take();
              this.comments();
              if (this.take() !== "|") this.fail();
              namespace = "any";
            } else if (this.peek() === "|") this.take();
            this.comments();
            const value = this.identifier();
            this.spaces();
            let operator = "",
              expected = "",
              insensitive: boolean | "html" = namespace === "none" && insensitiveHtmlAttributes.has(asciiLower(value)) ? "html" : false;
            if (this.peek() !== "]") {
              operator = this.take();
              if (operator !== "=") {
                if (!"~|^$*".includes(operator) || this.take() !== "=") this.fail();
                operator += "=";
              }
              this.spaces();
              expected =
                this.peek() === '"' || this.peek() === "'" ? this.quoted() : this.identifier();
              this.spaces();
              if (this.peek() !== "]") {
                const flag = asciiLower(this.identifier());
                if (flag !== "i" && flag !== "s") this.fail();
                insensitive = flag === "i";
                this.spaces();
              }
            }
            if (this.take() !== "]") this.fail();
            tests.push({ kind: "attribute", namespace, value, operator, expected, insensitive });
          } else {
            const value = asciiLower(this.identifier());
            if (value === "not") {
              if (inNot || this.take() !== "(") this.fail();
              const negated = this.list(true);
              if (
                negated.length !== 1 ||
                negated[0]!.length !== 1 ||
                negated[0]![0]!.tests.length !== 1
              )
                this.fail();
              if (this.take() !== ")") this.fail();
              tests.push({ kind: "pseudo", value, a: 0, b: 0, negated });
            } else if (
              ["nth-child", "nth-last-child", "nth-of-type", "nth-last-of-type"].includes(value)
            ) {
              if (this.take() !== "(") this.fail();
              const [a, b] = this.nth();
              this.spaces();
              if (this.take() !== ")") this.fail();
              tests.push({ kind: "pseudo", value, a, b });
            } else {
              if (
                ![
                  "root",
                  "scope",
                  "empty",
                  "first-child",
                  "last-child",
                  "only-child",
                  "first-of-type",
                  "last-of-type",
                  "only-of-type",
                  "any-link",
                  "link",
                  "visited",
                  "active",
                  "focus",
                  "hover",
                  "enabled",
                  "disabled",
                  "checked",
                  "indeterminate"
                ].includes(value)
              )
                this.fail();
              tests.push({ kind: "pseudo", value, a: 0, b: 0 });
            }
          }
          this.budget.charge("retainedBytes", 96);
          this.comments();
        }
        if (!tests.length) this.fail();
        parts.push({ tests, relation });
        this.budget.charge("retainedBytes", 64);
        const space = this.spaces();
        c = this.peek();
        if (!c || c === "," || c === ")") break;
        if (">+~".includes(c)) {
          relation = this.take() as Part["relation"];
          this.spaces();
        } else if (space) relation = " ";
        else this.fail();
      }
      result.push(parts);
      if (this.peek() !== ",") break;
      this.take();
    } while (this.at <= this.source.length);
    if (!inNot && this.peek()) this.fail();
    return result;
  }
  nth(): [number, number] {
    const digit = (c: string): boolean => c >= "0" && c <= "9";
    const digits = (): number => {
      if (!digit(this.peek())) this.fail();
      let out = 0;
      while (digit(this.peek())) out = out * 10 + Number(this.take());
      return out;
    };
    // cssparser saturates each integer token before applying a separate sign.
    const integer = (n: number): number => Math.max(-2147483648, Math.min(2147483647, n));
    this.spaces();
    const numeric = digit(this.peek()) ||
      ((this.peek() === "+" || this.peek() === "-") && digit(this.source[this.at + 1] ?? ""));
    let a = 1;
    let plus = false;
    if (numeric) {
      let sign = 1;
      if (this.peek() === "+" || this.peek() === "-") sign = this.take() === "-" ? -1 : 1;
      a = integer(sign * digits());
      if (!this.peek() || cssSpace(this.peek()) || this.peek() === ")" || this.comments()) return [0, a];
    } else if (this.peek() === "+") {
      this.take();
      this.comments();
      plus = true;
    }
    // Decode only CSS identifiers and dimension units. Escaped numbers and
    // punctuation must not turn into numeric tokens or formula delimiters.
    const identifier = this.identifier();
    this.budget.charge("work", identifier.length * 2);
    this.budget.charge("retainedBytes", identifier.length * 2);
    const word = asciiLower(identifier);
    let start = 0;
    if (!numeric && !plus) {
      if (word === "odd") return [2, 1];
      if (word === "even") return [2, 0];
      if (word[0] === "-") { a = -1; start = 1; }
    }
    if (word[start] !== "n") this.fail();
    if (word.length > start + 1) {
      if (word[start + 1] !== "-") this.fail();
      if (word.length > start + 2) {
        let b = 0;
        for (let i = start + 2; i < word.length; i++) {
          if (!digit(word[i]!)) this.fail();
          b = b * 10 + Number(word[i]);
        }
        return [a, integer(-b)];
      }
      this.spaces();
      return [a, -integer(digits())];
    }
    this.spaces();
    if (this.peek() === ")") return [a, 0];
    const sign = this.take();
    if (sign !== "+" && sign !== "-") this.fail();
    const signedToken = digit(this.peek());
    this.spaces();
    const b = digits(), multiplier = sign === "-" ? -1 : 1;
    return [a, signedToken ? integer(multiplier * b) : multiplier * integer(b)];
  }
}
function attribute(node: HtmlNode, name: string, budget: HtmlBudget): string | undefined {
  budget.charge("work", name.length);
  budget.charge("retainedBytes", name.length * 2);
  const expected = node.namespace === "html" ? asciiLower(name) : name;
  for (const a of node.attributes) {
    budget.charge("work", a.name.length + expected.length + 1);
    if (a.namespace === "none" && a.name === expected) return a.value;
  }
  return undefined;
}
function previous(node: HtmlNode, budget: HtmlBudget): HtmlNode | null {
  let n = node.previousSibling;
  while (n && n.kind !== "element") {
    budget.charge("work", 1);
    n = n.previousSibling;
  }
  return n;
}
function hasWord(value: string, word: string, budget: HtmlBudget): boolean {
  budget.charge("work", value.length + word.length);
  if (!word) return false;
  for (const c of word) if (cssSpace(c)) return false;
  let start = 0;
  for (let i = 0; i <= value.length; i++) {
    if (i === value.length || cssSpace(value[i]!)) {
      if (i - start === word.length && value.startsWith(word, start)) return true;
      start = i + 1;
    }
  }
  return false;
}
function matchesAttribute(value: string, namespace: HtmlNode["namespace"], test: Extract<Test, { kind: "attribute" }>, budget: HtmlBudget): boolean {
  let expected = test.expected;
  budget.charge("work", value.length + expected.length);
  if (test.insensitive === true || test.insensitive === "html" && namespace === "html") {
    budget.charge("retainedBytes", (value.length + expected.length) * 4);
    value = asciiLower(value);
    expected = asciiLower(expected);
  }
  switch (test.operator) {
    case "":
      return true;
    case "=":
      return value === expected;
    case "^=":
      return !!expected && value.startsWith(expected);
    case "$=":
      return !!expected && value.endsWith(expected);
    case "*=":
      return !!expected && value.includes(expected);
    case "|=":
      return value === expected || value.startsWith(expected + "-");
    case "~=":
      return hasWord(value, expected, budget);
    default:
      return false;
  }
}
function matchesTest(node: HtmlNode, test: Test, budget: HtmlBudget): boolean {
  budget.charge("work", 1);
  if (test.kind === "type") {
    budget.charge("work", node.name.length + test.value.length);
    budget.charge("retainedBytes", test.value.length * 2);
    return (
      test.namespace !== "none" &&
      (test.value === "*" ||
        node.name === (node.namespace === "html" ? asciiLower(test.value) : test.value))
    );
  }
  if (test.kind === "id") {
    const value = attribute(node, "id", budget);
    if (value === undefined) return false;
    budget.charge("work", value.length + test.value.length);
    return value === test.value;
  }
  if (test.kind === "class")
    return hasWord(attribute(node, "class", budget) ?? "", test.value, budget);
  if (test.kind === "attribute") {
    budget.charge("work", test.value.length);
    budget.charge("retainedBytes", test.value.length * 2);
    const name = node.namespace === "html" ? asciiLower(test.value) : test.value;
    for (const a of node.attributes) {
      budget.charge("work", a.name.length + name.length + 1);
      if (test.namespace === "none" && a.namespace !== "none") continue;
      const localName = a.namespace === "none" ? a.name : a.name.slice(a.name.indexOf(":") + 1);
      if (a.namespace !== "none") budget.charge("retainedBytes", localName.length * 2);
      if (localName === name && matchesAttribute(a.value, node.namespace, test, budget)) return true;
    }
    return false;
  }
  if (test.kind !== "pseudo") return false;
  const p = test.value;
  if (p === "not") return !matchesProgram(node, test.negated!, budget);
  if (p === "root" || p === "scope") return node.parent?.kind === "document";
  if (p === "any-link" || p === "link")
    return (
      node.namespace === "html" &&
      ["a", "area", "link"].includes(node.name) &&
      attribute(node, "href", budget) !== undefined
    );
  if (p === "empty") {
    for (const child of node.children) {
      budget.charge("work", 1);
      if (child.kind === "element" || (child.kind === "text" && child.data.length)) return false;
    }
    return true;
  }
  if (
    [
      "visited",
      "active",
      "focus",
      "hover",
      "enabled",
      "disabled",
      "checked",
      "indeterminate"
    ].includes(p)
  )
    return false;
  let index = 0,
    count = 0;
  for (const child of node.parent?.children ?? []) {
    budget.charge("work", 1);
    if (
      child.kind !== "element" ||
      (p.includes("of-type") && (child.name !== node.name || child.namespace !== node.namespace))
    )
      continue;
    count++;
    if (child === node) index = count;
  }
  if (!index) return false;
  if (p.startsWith("first-")) return index === 1;
  if (p.startsWith("last-")) return index === count;
  if (p.startsWith("only-")) return count === 1;
  if (p.includes("last")) index = count - index + 1;
  const delta = index - test.b;
  return test.a === 0 ? delta === 0 : delta / test.a >= 0 && delta % test.a === 0;
}
function matchesProgram(node: HtmlNode, program: Program, budget: HtmlBudget): boolean {
  const match = (n: HtmlNode, parts: Part[], at: number, depth: number): boolean => {
    budget.bound("depth", depth);
    budget.charge("work", 1);
    if (n.kind !== "element" || !parts[at]!.tests.every((t) => matchesTest(n, t, budget)))
      return false;
    if (!at) return true;
    const relation = parts[at]!.relation;
    if (relation === ">") return !!n.parent && match(n.parent, parts, at - 1, depth + 1);
    if (relation === "+") {
      const prev = previous(n, budget);
      return !!prev && match(prev, parts, at - 1, depth + 1);
    }
    if (relation === "~") {
      for (let prev = previous(n, budget); prev; prev = previous(prev, budget))
        if (match(prev, parts, at - 1, depth + 1)) return true;
      return false;
    }
    for (let parent = n.parent; parent; parent = parent.parent) {
      budget.charge("work", 1);
      if (match(parent, parts, at - 1, depth + 1)) return true;
    }
    return false;
  };
  return program.some((parts) => match(node, parts, parts.length - 1, 0));
}
/** Compile once; matching and traversal remain live under detach mutations. */
export function selectHtml(
  root: HtmlNode,
  selector: string,
  options: HtmlOptions
): Generator<HtmlNode, void> {
  const budget = new HtmlBudget(options);
  const program = new SelectorParser(selector, budget).list();
  const internalRoot = getInternalHtmlNode(root);
  if (!internalRoot) throw new HtmlError("E_OWNERSHIP", "Unowned HTML node");
  return (function* () {
    let node: FastMutableNode | null = internalRoot;
    let start = true;
    let depth = 0;
    while (node) {
      budget.charge("work", 1);
      budget.bound("depth", depth);
      const current: FastMutableNode = node;
      const entering = start;
      if (start) {
        if (current.children.length) {
          node = current.children[0]! as FastMutableNode;
          depth++;
        } else start = false;
      } else {
        if (current === internalRoot) return;
        if (current.nextSibling) {
          node = current.nextSibling as FastMutableNode;
          start = true;
        } else {
          node = current.parent as FastMutableNode | null;
          depth = Math.max(0, depth - 1);
        }
      }
      if (entering) {
        budget.charge("work", 1);
        if (current.kind === "element" && matchesProgram(current, program, budget)) {
          yield getPublicHtmlView(current);
        }
      }
    }
  })();
}
