export const maxNesting = 256;
/** HTML token values, keyed by their field; ordinary strings remain literal. */
export const htmlIds: unique symbol = Symbol("DOT HTML IDs");
const htmlKeys: unique symbol = Symbol("DOT HTML attribute names");
interface IdKinds {
  [htmlIds]?: Record<string, string>;
}
export type Attributes = Record<string, string> &
  IdKinds & {
    [htmlKeys]?: Record<string, string>;
  };
export function isHtmlId(owner: IdKinds, key: string, value: string | undefined): boolean {
  return value !== undefined && owner[htmlIds]?.[key] === value;
}
/** Merge attribute values and their lexical kinds together, including plain overrides. */
export function assignAttributes(target: Attributes, source: Attributes): Attributes {
  const kinds: Record<string, string> = Object.assign(Object.create(null), target[htmlIds]);
  const keys: Record<string, string> = Object.assign(Object.create(null), target[htmlKeys]);
  for (const key of Object.keys(source)) {
    delete kinds[key];
    delete keys[key];
    if (isHtmlId(source, key, source[key])) kinds[key] = source[key]!;
    if (source[htmlKeys]?.[key] === key) keys[key] = key;
  }
  Object.assign(target, source);
  if (Object.keys(kinds).length) target[htmlIds] = kinds;
  else delete target[htmlIds];
  if (Object.keys(keys).length) target[htmlKeys] = keys;
  else delete target[htmlKeys];
  return target;
}
export interface NodeRef extends IdKinds {
  id: string;
  port?: string;
  compass?: string;
}
export interface NodeStatement {
  kind: "node";
  node: NodeRef;
  attributes: Attributes;
}
export interface EdgeStatement {
  kind: "edge";
  endpoints: (NodeRef | NodeRef[] | Subgraph)[];
  attributes: Attributes;
}
export interface AttributeStatement {
  kind: "attributes";
  target: "graph" | "node" | "edge";
  attributes: Attributes;
}
export interface Subgraph extends IdKinds {
  kind: "subgraph";
  id?: string;
  statements: Statement[];
}
export type Statement = NodeStatement | EdgeStatement | AttributeStatement | Subgraph;
export interface DotGraph extends IdKinds {
  kind: "graph";
  directed: boolean;
  strict: boolean;
  id?: string;
  statements: Statement[];
}
interface Token {
  value: string;
  kind: "id" | "html" | "quoted" | "symbol" | "eof";
  offset: number;
}
const escapedAttributes = new Set([
  "label", "xlabel", "headlabel", "taillabel",
  "tooltip", "headtooltip", "tailtooltip", "labeltooltip", "edgetooltip",
  "URL", "href", "url", "edgeURL", "edgehref", "headURL", "headhref",
  "tailURL", "tailhref", "labelURL", "labelhref"
]);
const reserved = new Set(["graph", "node", "edge", "subgraph", "strict", "digraph"]);
const compass = new Set(["n", "ne", "e", "se", "s", "sw", "w", "nw", "c", "_"]);
const whitespace = (c: string) => c === " " || c === "\n" || c === "\r" || c === "\t" || c === "\f";
const digit = (c: string) => c >= "0" && c <= "9";
const letter = (c: string) =>
  c === "_" || (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c.charCodeAt(0) >= 128;

/** DOT lexer. HTML IDs are balanced tokens, not interpreted markup. */
function tokenize(source: string, checkBudget?: () => void): Token[] {
  checkBudget?.();
  let checked = 0;
  const check = () => {
    if (i - checked >= 1024) { checkBudget?.(); checked = i; }
  };
  const tokens: Token[] = [];
  let i = 0;
  const fail = (message: string): never => {
    throw new SyntaxError(`${message} at offset ${i}`);
  };
  while (i < source.length) {
    check();
    const c = source[i]!;
    if (whitespace(c)) {
      i++;
      continue;
    }
    if (c === "#" || source.startsWith("//", i)) {
      while (i < source.length && source[i] !== "\n") { i++; check(); }
      continue;
    }
    if (source.startsWith("/*", i)) {
      i += 2;
      while (i < source.length && !source.startsWith("*/", i)) { i++; check(); }
      if (i === source.length) fail("Unterminated comment");
      i += 2;
      continue;
    }
    const offset = i;
    if (source.startsWith("->", i) || source.startsWith("--", i)) {
      tokens.push({ value: source.slice(i, i + 2), kind: "symbol", offset });
      i += 2;
      continue;
    }
    if ("{}[]=:;, +".includes(c)) {
      tokens.push({ value: c, kind: "symbol", offset });
      i++;
      continue;
    }
    if (c === '"') {
      let value = "";
      i++;
      while (i < source.length && source[i] !== '"') {
        check();
        if (source[i] === "\\") {
          i++;
          if (i === source.length) fail("Unterminated escape");
          if (source[i] === "\n") {
            i++;
            continue;
          }
          if (source[i] === "\r" && source[i + 1] === "\n") {
            i += 2;
            continue;
          }
          const escaped = source[i]!;
          value += escaped === '"' ? escaped : "\\" + escaped;
          i++;
        } else value += source[i++]!;
      }
      if (source[i] !== '"') fail("Unterminated string");
      i++;
      tokens.push({ value, kind: "quoted", offset });
      continue;
    }
    if (c === "<") {
      let depth = 0;
      let quote = "";
      do {
        check();
        const ch = source[i++]!;
        if (quote) {
          if (ch === quote) quote = "";
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === "<") {
          if (source.startsWith("!--", i)) {
            i += 3;
            while (i < source.length && !source.startsWith("-->", i)) { i++; check(); }
            if (i === source.length) fail("Unterminated HTML comment");
            i += 3;
          } else depth++;
        } else if (ch === ">") depth--;
      } while (i < source.length && depth > 0);
      if (depth !== 0 || quote) fail("Unterminated HTML ID");
      tokens.push({ value: source.slice(offset, i), kind: "html", offset });
      continue;
    }
    if (letter(c)) {
      i++;
      while (i < source.length && (letter(source[i]!) || digit(source[i]!))) { i++; check(); }
    } else if (digit(c) || c === "." || c === "-") {
      if (c === "-") i++;
      let digits = 0;
      while (i < source.length && digit(source[i]!)) {
        check();
        i++;
        digits++;
      }
      if (source[i] === ".") {
        i++;
        while (i < source.length && digit(source[i]!)) {
        check();
          i++;
          digits++;
        }
      }
      if (!digits) fail("Invalid numeric ID");
    } else fail("Unexpected character");
    tokens.push({ value: source.slice(offset, i), kind: "id", offset });
  }
  tokens.push({ value: "", kind: "eof", offset: source.length });
  return tokens;
}

export function parseDot(source: string, options: { checkBudget?: () => void } = {}): DotGraph {
  const graphs = parseDotGraphs(source, options);
  const first = graphs.next();
  if (first.done) throw new SyntaxError(`Expected graph or digraph at offset ${source.length}`);
  if (!graphs.next().done) throw new SyntaxError("Trailing input: expected a single graph");
  return first.value;
}

/** Read consecutive graphs using the same lexer, keeping each graph's state separate. */
export function* parseDotGraphs(source: string, options: { checkBudget?: () => void } = {}): Generator<DotGraph, void> {
  const { checkBudget } = options;
  const tokens = tokenize(source, checkBudget);
  let position = 0;
  let nesting = 0;
  const peek = () => tokens[position]!;
  const fail = (message: string): never => {
    throw new SyntaxError(`${message} at offset ${peek().offset}`);
  };
  const accept = (value: string) => {
    if (peek().value !== value || peek().kind !== "symbol") return false;
    position++;
    return true;
  };
  const keyword = (value: string) => peek().kind === "id" && peek().value.toLowerCase() === value;
  const expect = (value: string) => {
    if (!accept(value)) fail(`Expected ${value}`);
  };
  const id = (label = false): Token => {
    checkBudget?.();
    const token = peek();
    if (
      !["id", "html", "quoted"].includes(token.kind) ||
      (token.kind === "id" && reserved.has(token.value.toLowerCase()))
    )
      fail("Expected ID");
    position++;
    let value = token.value;
    if (token.kind === "quoted")
      while (accept("+")) {
        checkBudget?.();
        if (peek().kind !== "quoted") fail("Expected quoted string after +");
        value += peek().value;
        position++;
      }
    return {
      ...token,
      value: label || token.kind !== "quoted" ? value : value.split("\\\\").join("\\")
    };
  };
  const retain = (owner: IdKinds, key: string, token: Token): string => {
    if (token.kind === "html") (owner[htmlIds] ??= Object.create(null))[key] = token.value;
    else if (owner[htmlIds]) {
      delete owner[htmlIds][key];
      if (!Object.keys(owner[htmlIds]).length) delete owner[htmlIds];
    }
    return token.value;
  };
  const attribute = (result: Attributes, key: Token) => {
    expect("=");
    result[key.value] = retain(result, key.value, id(escapedAttributes.has(key.value)));
    if (key.kind === "html") (result[htmlKeys] ??= Object.create(null))[key.value] = key.value;
    else if (result[htmlKeys]) {
      delete result[htmlKeys][key.value];
      if (!Object.keys(result[htmlKeys]).length) delete result[htmlKeys];
    }
  };
  const attrs = (): Attributes => {
    const result: Attributes = Object.create(null) as Attributes;
    while (accept("[")) {
      while (!accept("]")) {
        attribute(result, id());
        accept(",");
        accept(";");
      }
    }
    return { ...result };
  };
  const ref = (name: Token): NodeRef => {
    const result: NodeRef = { id: name.value };
    retain(result, "id", name);
    if (accept(":")) {
      const port = id();
      if (accept(":")) {
        result.port = retain(result, "port", port);
        result.compass = id().value;
        if (!compass.has(result.compass)) fail("Invalid compass point");
      } else if (compass.has(port.value)) result.compass = port.value;
      else result.port = retain(result, "port", port);
    }
    return result;
  };
  const nodelist = (name: Token): NodeRef | NodeRef[] => {
    const first = ref(name);
    if (!accept(",")) return first;
    const nodes = [first];
    do nodes.push(ref(id()));
    while (accept(","));
    return nodes;
  };
  let directed = false;
  function subgraph(): Subgraph {
    const result: Subgraph = { kind: "subgraph", statements: [] };
    if (keyword("subgraph")) {
      position++;
      if (peek().kind !== "symbol") result.id = retain(result, "id", id());
    }
    result.statements = statements();
    return result;
  }
  function statements(): Statement[] {
    if (++nesting > maxNesting) fail(`DOT nesting exceeds ${maxNesting}`);
    expect("{");
    const result: Statement[] = [];
    while (!accept("}")) {
      checkBudget?.();
      if (accept(";") || accept(",")) continue;
      if (
        ["graph", "node", "edge"].some(keyword) &&
        tokens[position + 1]?.kind === "symbol" &&
        tokens[position + 1]?.value === "["
      ) {
        const target = peek().value.toLowerCase() as AttributeStatement["target"];
        position++;
        result.push({ kind: "attributes", target, attributes: attrs() });
        continue;
      }
      let endpoint: NodeRef | NodeRef[] | Subgraph;
      if (keyword("subgraph") || (peek().kind === "symbol" && peek().value === "{"))
        endpoint = subgraph();
      else {
        const name = id();
        if (peek().kind === "symbol" && peek().value === "=") {
          const attributes: Attributes = Object.create(null) as Attributes;
          attribute(attributes, name);
          result.push({ kind: "attributes", target: "graph", attributes: { ...attributes } });
          continue;
        }
        endpoint = nodelist(name);
      }
      const endpoints = [endpoint];
      while (peek().kind === "symbol" && (peek().value === "->" || peek().value === "--")) {
        if (peek().value !== (directed ? "->" : "--")) fail("Wrong edge operator for graph type");
        position++;
        endpoints.push(
          keyword("subgraph") || (peek().kind === "symbol" && peek().value === "{")
            ? subgraph()
            : nodelist(id())
        );
      }
      if (endpoints.length > 1) {
        result.push({ kind: "edge", endpoints, attributes: attrs() });
      } else if ("kind" in endpoint) result.push(endpoint);
      else {
        const attributes = attrs();
        for (const node of Array.isArray(endpoint) ? endpoint : [endpoint])
          result.push({ kind: "node", node, attributes: { ...attributes } });
      }
      accept(";");
    }
    nesting--;
    return result;
  }
  while (peek().kind !== "eof") {
    let strict = false;
    if (keyword("strict")) {
      strict = true;
      position++;
    }
    if (!keyword("digraph") && !keyword("graph")) fail("Expected graph or digraph");
    directed = keyword("digraph");
    position++;
    const graph: DotGraph = { kind: "graph", directed, strict, statements: [] };
    if (peek().kind !== "symbol") graph.id = retain(graph, "id", id());
    graph.statements = statements();
    yield graph;
  }
}

/** Serialize within a UTF-8 byte budget, charging before escaping or appending text. */
export function serializeDot(graph: DotGraph, maxOutputBytes = 16 * 1024 * 1024, checkBudget?: () => void): string {
  const chunks: string[] = [];
  let bytes = 0;
  const write = (value: string, quoted = false, label = false) => {
    checkBudget?.();
    let size = quoted ? 2 : 0;
    for (const c of value) {
      const code = c.codePointAt(0)!;
      size += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      if (quoted && (c === '"' || (c === "\\" && !label))) size++;
      if (bytes + size > maxOutputBytes) throw new RangeError("output byte limit exceeded");
    }
    if (bytes + size > maxOutputBytes) throw new RangeError("output byte limit exceeded");
    bytes += size;
    chunks.push(
      quoted
        ? '"' + (label ? value : value.split("\\").join("\\\\")).split('"').join('\\"') + '"'
        : value
    );
  };
  const identifier = (owner: IdKinds, key: string, value: string) =>
    write(value, !isHtmlId(owner, key, value));
  const attributes = (values: Attributes) => {
    const entries = Object.entries(values);
    if (!entries.length) return;
    write(" [");
    entries.forEach(([key, value], i) => {
      if (i) write(", ");
      write(key, values[htmlKeys]?.[key] !== key);
      write("=");
      write(value, !isHtmlId(values, key, value), escapedAttributes.has(key));
    });
    write("]");
  };
  const reference = (node: NodeRef) => {
    identifier(node, "id", node.id);
    if (node.port !== undefined) {
      write(":");
      identifier(node, "port", node.port);
    }
    if (node.compass !== undefined) write(":" + node.compass);
  };
  const sub = (value: Subgraph) => {
    write("subgraph");
    if (value.id !== undefined) {
      write(" ");
      identifier(value, "id", value.id);
    }
    write(" {\n");
    body(value.statements);
    write("}");
  };
  const body = (statements: Statement[]): void => {
    for (const statement of statements) {
      if (statement.kind === "subgraph") sub(statement);
      else if (statement.kind === "node") {
        reference(statement.node);
        attributes(statement.attributes);
      } else if (statement.kind === "edge") {
        statement.endpoints.forEach((endpoint, i) => {
          if (i) write(graph.directed ? " -> " : " -- ");
          if (Array.isArray(endpoint)) endpoint.forEach((node, j) => {
            if (j) write(", ");
            reference(node);
          });
          else if ("kind" in endpoint) sub(endpoint);
          else reference(endpoint);
        });
        attributes(statement.attributes);
      } else {
        if (!Object.keys(statement.attributes).length) continue;
        write(statement.target);
        attributes(statement.attributes);
      }
      write(";\n");
    }
  };
  if (graph.strict) write("strict ");
  write(graph.directed ? "digraph" : "graph");
  if (graph.id !== undefined) {
    write(" ");
    identifier(graph, "id", graph.id);
  }
  write(" {\n");
  body(graph.statements);
  write("}\n");
  return chunks.join("");
}
