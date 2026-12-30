import type {ExecutionContext} from "./execution.js";
import {writeHtmlMetadata} from "./html-writer.js";
import type {Document, InputSource, MetadataObject, MetadataValue, SerializedDocument, WriteOptions} from "./types.js";

/** Pandoc uses context-free Unicode casing (Greek sigma never becomes final sigma). */
export function templateCase(value: string, uppercase: boolean): string {
  if (uppercase) return value.toUpperCase();
  let result = "";
  for (const char of value) result += char.toLowerCase();
  return result;
}

/** Local templates use the same byte/work/output ceilings as document conversion. */
export class LocalTemplate {
  private template: string | undefined;
  private readonly includes: Record<string, string> = {};
  constructor(private readonly context: ExecutionContext, private readonly options: WriteOptions) {}
  async acquire(): Promise<void> {
    const text = async (input: InputSource) => {
      this.context.charge("includes", 1);
      const bytes = await this.context.acquire("bytes" in input ? [input.bytes] : input.chunks, "resourceBytes");
      return this.context.decodeUtf8([bytes]);
    };
    if (this.options.template) this.template = await text(this.options.template);
    for (const [key, sources] of Object.entries({"header-includes": this.options.includeInHeader, "include-before": this.options.includeBeforeBody, "include-after": this.options.includeAfterBody})) {
      const parts: string[] = [];
      for (const source of sources ?? []) parts.push(await text(source));
      this.includes[key] = parts.join("");
    }
  }
  async render(serialized: SerializedDocument, metadata: Document["metadata"]): Promise<SerializedDocument> {
    if (serialized.kind !== "text") return serialized;
    const c = this.context;
    let body = serialized.text;
    const before = this.includes["include-before"] ?? "", after = this.includes["include-after"] ?? "", header = this.includes["header-includes"] ?? "";
    if (this.template === undefined) {
      if (!before && !after && !header) return serialized;
      if (body.includes("<body>")) body = body.replace("<body>\n", `<body>\n${before}`).replace("</body>", `${after}</body>`).replace("</head>", `${header}</head>`);
      else body = before + body + after;
      c.charge("retainedBytes", body.length * 2);
      return {kind: "text", text: body};
    }
    const values: Record<string, MetadataValue> = {...this.options.variables, ...this.includes, body: before + body + after};
    for (const [key, value] of Object.entries(metadata)) if (!Object.hasOwn(values, key)) values[key] = await writeHtmlMetadata(value, c);
    const stringify = (value: MetadataValue | undefined): string => value === undefined || value === null ? "" : Array.isArray(value) ? value.map(stringify).join("") : typeof value === "object" ? "true" : String(value);
    const truthy = async (value: MetadataValue | undefined): Promise<boolean> => {
      await c.cooperate();
      if (!Array.isArray(value)) return typeof value === "number" || Boolean(value);
      for (const item of value) if (await truthy(item)) return true;
      return false;
    };
    const expression = (source: string, bindings: Record<string, MetadataValue>) => {
      const [key = "", ...pipes] = source.split("/");
      if (!key || ["else", "endif", "endfor", "sep"].includes(key) || key.split(".").some(part => !part || [...part].some(ch => !(ch >= "a" && ch <= "z") && !(ch >= "A" && ch <= "Z") && !(ch >= "0" && ch <= "9") && !"_-".includes(ch)))) c.fail("E_UNSUPPORTED_FEATURE", `Unsupported template expression: ${source}`);
      let prefix = key, value: MetadataValue | undefined;
      while (!Object.hasOwn(bindings, prefix) && prefix.includes(".")) prefix = prefix.slice(0, prefix.lastIndexOf("."));
      if (Object.hasOwn(bindings, prefix)) value = bindings[prefix];
      for (const field of key.slice(prefix.length).split(".").slice(1)) value = value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, field) ? (value as MetadataObject)[field] : undefined;
      for (const pipe of pipes) {
        if (pipe !== "uppercase" && pipe !== "lowercase") c.fail("E_UNSUPPORTED_FEATURE", `Unsupported template pipe: ${pipe}`);
        const transform = (item: MetadataValue): MetadataValue => {
          c.checkpoint();
          if (Array.isArray(item)) return item.map(transform);
          if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, transform(value)]));
          if (typeof item !== "string") return item;
          const result = templateCase(item, pipe === "uppercase");
          c.charge("retainedBytes", result.length * 2);
          return result;
        };
        if (value !== undefined) value = transform(value);
      }
      return {key, value};
    };
    const afterEndline = (position: number) => {
      if (this.template![position] === "\r") position++;
      if (this.template![position] === "\n") position++;
      return position;
    };
    const render = async (start: number, end: number, bindings: Record<string, MetadataValue>, depth: number): Promise<string> => {
      c.bound("depth", depth);
      const parts: string[] = []; let length = 0;
      const append = (part: string) => {length += part.length; c.bound("outputBytes", length); c.charge("retainedBytes", part.length * 2); parts.push(part);};
      for (let i = start; i < end;) {
        await c.cooperate();
        const open = this.template!.indexOf("$", i);
        if (open < 0 || open >= end) {append(this.template!.slice(i, end)); break;}
        append(this.template!.slice(i, open));
        const close = this.template!.indexOf("$", open + 1);
        if (close < 0 || close >= end) c.fail("E_PARSE", "Unclosed template interpolation");
        const token = this.template!.slice(open + 1, close);
        i = close + 1;
        if (!token) {append("$"); continue;}
        const loop = token.startsWith("for(") && token.endsWith(")"), condition = token.startsWith("if(") && token.endsWith(")");
        if (loop || condition) {
          const {key, value} = expression(token.slice(loop ? 4 : 3, -1), bindings);
          // A newline immediately after the opener makes this a multiline block.
          const bodyStart = afterEndline(i), multiline = bodyStart !== i;
          i = bodyStart;
          let nesting = 1, cursor = i, alternate = -1, separator = -1, finish = -1, finishEnd = -1;
          while (cursor < end) {
            await c.cooperate();
            const a = this.template!.indexOf("$", cursor), b = this.template!.indexOf("$", a + 1);
            if (a < 0 || b < 0 || b >= end) break;
            const t = this.template!.slice(a + 1, b);
            if (t.startsWith("if(") || t.startsWith("for(")) nesting++;
            if (t === "endif" || t === "endfor") {if (--nesting === 0) {if (t !== (loop ? "endfor" : "endif")) c.fail("E_PARSE", "Mismatched template block"); finish = a; finishEnd = b + 1; break;}}
            if (t === "else" && nesting === 1) alternate = a;
            if (t === "sep" && nesting === 1) separator = a;
            cursor = b + 1;
          }
          if (finish < 0) c.fail("E_PARSE", "Unclosed template block");
          if (multiline) finishEnd = afterEndline(finishEnd);
          if (loop) {
            if (alternate >= 0) c.fail("E_PARSE", "Unexpected else in template loop");
            let first = true;
            for (const item of Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]) {
              if (!first && separator >= 0) append(await render(multiline ? afterEndline(separator + 5) : separator + 5, finish, bindings, depth + 1));
              append(await render(i, separator < 0 ? finish : separator, {...bindings, [key]: item, it: item}, depth + 1));
              first = false;
            }
          } else if (await truthy(value)) append(await render(i, alternate < 0 ? finish : alternate, bindings, depth + 1));
          else if (alternate >= 0) append(await render(multiline ? afterEndline(alternate + 6) : alternate + 6, finish, bindings, depth + 1));
          i = finishEnd;
        } else {
          let value = stringify(expression(token, bindings).value);
          // A body followed by a template newline occupies one line ending.
          if (token === "body" && this.template![i] === "\n" && value.endsWith("\n")) value = value.slice(0, -1);
          let indentStart = open;
          while (indentStart > 0 && this.template![indentStart - 1] === " ") {indentStart--; await c.cooperate();}
          const indent = indentStart === 0 || this.template![indentStart - 1] === "\n" ? this.template!.slice(indentStart, open) : "";
          if (!indent) append(value);
          else for (let offset = 0; offset < value.length;) {
            if (offset && value[offset] !== "\n") append(indent);
            const newline = value.indexOf("\n", offset), end = newline < 0 ? value.length : newline + 1;
            append(value.slice(offset, end));
            offset = end;
            await c.cooperate();
          }
        }
      }
      c.charge("retainedBytes", length * 2);
      return parts.join("");
    };
    return {kind: "text", text: await render(0, this.template.length, values, 0)};
  }
}
