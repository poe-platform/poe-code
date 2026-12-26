import {htmlImageWidth} from "./html-image-width.js";
import {htmlMath} from "./html-math.js";
import {codeLanguage, highlightCode, highlightStylesheet} from "./html-highlight.js";
import { taskListItemState, taskListState } from "./task-list.js";
import type { Alignment, Attr, Block, Caption, ColSpec, Inline, MetaValue, Row } from "./ast-types.js";
import type { AdapterContext, Document, MetadataValue, SerializedDocument } from "./types.js";
import { PandocError } from "./errors.js";
import { htmlTablePercent, placeRows } from "./tables.js";

const alignment: Record<Alignment, string> = {AlignLeft: "left", AlignRight: "right", AlignCenter: "center", AlignDefault: ""};
const numbering = {DefaultStyle: "", Example: "1", Decimal: "1", LowerRoman: "i", UpperRoman: "I", LowerAlpha: "a", UpperAlpha: "A"};
const formatting = {Emph: "em", Underline: "u", Strong: "strong", Strikeout: "del", Superscript: "sup", Subscript: "sub", SmallCaps: "span"};

/** Pure serialization, never resource resolution or sanitization. */
class HtmlWriter {
  private readonly chunks: string[] = [];
  private length = 0;
  private codeCount = 0;
  private highlighted = false;
  private readonly reserved = new Set<string>();
  private readonly embeddedResources = new Map<string, Uint8Array>();
  private readonly headings = new Set<string>();
  private readonly notes: {blocks: readonly Block[]; id: string; ref: string; path: string}[] = [];
  private readonly sections: {node: Extract<Block, {t: "Header"}>; id: string; number: string}[] = [];
  private readonly sectionByNode = new WeakMap<object, {id: string; number: string}>();
  private readonly counters = [0, 0, 0, 0, 0, 0];
  constructor(readonly context: AdapterContext) {}
  fail(message: string, path?: string, code: "E_CAPABILITY" | "E_OPTION" = "E_CAPABILITY"): never {
    throw new PandocError(code, this.context.operation ?? "write", message, "html5", path);
  }
  add(text: string): void {
    this.context.checkpoint(text.length + 1);
    this.context.bound("outputBytes", this.length + text.length);
    this.context.charge("retainedBytes", text.length * 2);
    this.context.charge("references", 1);
    this.chunks.push(text); this.length += text.length;
  }
  escape(text: string, attribute = false, code = false): void {
    if (!code && !this.context.ascii && text.length < 256 && !/[\0&<>\r"]/.test(text)) {
      if (text) this.add(text);
      return;
    }
    let chunk = "";
    for(const ch of text) {
      if(ch === "\0") this.fail("NUL cannot be represented in HTML");
      let rep = ch;
      if (this.context.ascii && ch.codePointAt(0)! > 127) rep = `&#${ch.codePointAt(0)};`;
      else if (ch === "&") rep = "&amp;";
      else if (ch === "<") rep = "&lt;";
      else if (ch === ">") rep = "&gt;";
      else if (ch === "\r") rep = "&#13;";
      else if ((attribute || code) && ch === '"') rep = "&quot;";
      else if (code && ch === "'") rep = "&#39;";
      chunk += rep;
      if(chunk.length >= 256) {this.add(chunk); chunk = "";}
    }
    if(chunk) this.add(chunk);
  }
  attribute(key: string, value: string): void {this.add(` ${key}="`); this.escape(value, true); this.add('"');}
  attrs(attr: Attr, id = attr[0], image = false, codeBlock = false): void {
    if(id) this.attribute("id", id);
    if(attr[1].length) this.attribute("class", attr[1].join(" "));
    const seen = new Set(["id", "class"]);
    const imageStyles: string[] = [];
    for(const [name, value] of attr[2]) {
      if (name === "style" && !seen.has(name)) {
        seen.add(name);
        for (const declaration of value.split(";")) {
          if (!declaration.trim()) continue;
          const colon = declaration.indexOf(":"), property = declaration.slice(0, colon).trim().toLowerCase(), setting = declaration.slice(colon + 1).trim().toLowerCase();
          if (colon < 0 || !(property === "direction" && ["ltr", "rtl"].includes(setting) || property === "unicode-bidi" && ["isolate", "isolate-override"].includes(setting))) this.fail("Unsupported HTML style");
          imageStyles.push(`${property}:${setting}`);
        }
        continue;
      }
      const allowed = ["title", "lang", "dir", "role", "scope"].includes(name) || name.startsWith("data-") || name.startsWith("aria-");
      const key = codeBlock && !allowed ? `data-${name}` : name;
      if (image && (key === "width" || key === "height") && !seen.has(key)) {
        seen.add(key);
        const [name, dimension] = htmlImageWidth(value, key);
        if (name === "style") imageStyles.push(dimension);
        else this.attribute(name, dimension);
        continue;
      }
      // Explicit passive vocabulary; URL-bearing and active attributes cannot bypass targets.
      if(seen.has(key) || (!allowed && !codeBlock) ||
        [...key].some(ch => !(ch >= "a" && ch <= "z") && !(ch >= "0" && ch <= "9") && ch !== "-")) this.fail("Unsupported HTML attribute");
      if(key === "dir" && !["ltr", "rtl", "auto"].includes(value)) this.fail("Invalid HTML direction");
      seen.add(key); this.attribute(key, value);
    }
    if (imageStyles.length) this.attribute("style", imageStyles.join(";"));
  }
  url(value: string): string {
    if(value.trim() !== value || [...value].some(ch => ch.charCodeAt(0) <= 31 || ch.charCodeAt(0) === 127 || ch === "\\")) this.fail("Unsupported URL characters");
    const colon = value.indexOf(":"), boundary = [value.indexOf("/"), value.indexOf("?"), value.indexOf("#")].filter(n => n >= 0);
    if(colon >= 0 && boundary.every(n => colon < n)) {
      const scheme = value.slice(0, colon).toLowerCase();
      if(!["http", "https", "mailto", "tel"].includes(scheme)) this.fail("Unsupported URI scheme");
    }
    // Percent-encode URL syntax hazards first; then attribute-escape the resulting URL.
    let result = "";
    for(const ch of value) {this.context.checkpoint(); result += ch === " " || ch === '"' || ch === "<" || ch === ">" || ch === "`" ? encodeURIComponent(ch) : ch;}
    this.context.charge("retainedBytes", result.length * 2);
    return result;
  }
  reserve(value: unknown): void {
    this.context.checkpoint();
    if(!value || typeof value !== "object") return;
    if(Array.isArray(value)) {
      if(value.length === 3 && typeof value[0] === "string" && Array.isArray(value[1]) && Array.isArray(value[2]) && value[0]) this.reserved.add(value[0]);
      for(const child of value) this.reserve(child);
    } else {
      if (this.context.highlightStyle !== "none" && "t" in value && value.t === "CodeBlock") this.highlighted ||= !!codeLanguage((value as Extract<Block, {t: "CodeBlock"}>).c[0][1]);
      for(const child of Object.values(value)) this.reserve(child);
    }
  }
  unique(base: string, used = this.reserved): string {
    let id = base, suffix = 1;
    while(used.has(id) || (id !== base && this.reserved.has(id))) {this.context.checkpoint(); id = `${base}-${suffix++}`;}
    used.add(id); this.reserved.add(id); return id;
  }
  plain(nodes: readonly Inline[]): string {
    let result = "";
    for(const node of nodes) {
      this.context.checkpoint();
      switch(node.t) {
        case "Str": result += node.c; break;
        case "Space": case "SoftBreak": case "LineBreak": result += " "; break;
        case "Code": case "Math": case "RawInline": result += node.c[1]; break;
        case "Span": case "Link": case "Image": case "Quoted": case "Cite": result += this.plain(node.c[1]); break;
        case "Note": break;
        default: result += this.plain(node.c);
      }
      this.context.bound("text", result.length);
    }
    this.context.charge("retainedBytes", result.length * 2); return result;
  }
  raw(format: string, text: string, path: string): void {
    const policy = this.context.rawContent ?? (this.context.lossy ? "escape" : "reject");
    if(policy === "reject") this.fail("Raw content requires an explicit HTML policy", path);
    if(policy === "retain") {
      if(!["html", "html5"].includes(format)) this.fail("Only HTML raw content can be retained", path);
      this.context.report({code: "W_RAW_CONTENT", operation: this.context.operation ?? "write", format: "html5", location: path,
        message: "Retained raw HTML may contain dangerous markup; conversion is not sanitization"});
      this.add(text);
    } else {
      if(this.context.rawContent === undefined && this.context.lossy) this.context.report({code: "W_TABLE_LOSS", operation: this.context.operation ?? "write", format: "html5", location: path, message: "Escaped raw content"});
      this.escape(text);
    }
  }
  async inlines(nodes: readonly Inline[], path: string, start = 0): Promise<void> {
    for(let i = start; i < nodes.length; i++) {
      const node = nodes[i]!;
      if (this.context.sinceYield !== undefined && this.context.sinceYield < 255) this.context.checkpoint(); else await this.context.cooperate(); const p = `${path}[${i}]`;
      switch(node.t) {
        case "Str": this.escape(node.c); break;
        case "Space": this.add(" "); break;
        case "SoftBreak": this.add(this.context.wrap === "none" ? " " : "\n"); break;
        case "LineBreak": this.add("<br>"); break;
        case "Emph": case "Underline": case "Strong": case "Strikeout": case "Superscript": case "Subscript": case "SmallCaps": {
          const tag = formatting[node.t]; this.add(`<${tag}${node.t === "SmallCaps" ? ' class="smallcaps"' : ""}>`);
          await this.inlines(node.c, `${p}.c`); this.add(`</${tag}>`); break;
        }
        case "Quoted": this.add(node.c[0] === "SingleQuote" ? "‘" : "“"); await this.inlines(node.c[1], `${p}.c[1]`); this.add(node.c[0] === "SingleQuote" ? "’" : "”"); break;
        case "Cite": {
          this.add('<span class="citation" data-cites="');
          for (const [index, citation] of node.c[0].entries()) {
            if (index) this.add(" ");
            this.escape(citation.citationId, true);
          }
          this.add('">'); await this.inlines(node.c[1], `${p}.c[1]`); this.add("</span>"); break;
        }
        case "Code": this.add("<code"); this.attrs(node.c[0]); this.add(">"); this.escape(node.c[1]); this.add("</code>"); break;
        case "Math":
          this.add(`<span class="math ${node.c[0] === "InlineMath" ? "inline" : "display"}">`);
          this.context.charge("retainedBytes", node.c[1].length * 2);
          for (const token of htmlMath(node.c[1], node.c[0] === "InlineMath", this.context)) {
            if (token.markup) this.add(token.text); else this.escape(token.text);
          }
          this.add("</span>"); break;
        case "RawInline":
          if (this.context.rawContent !== undefined) this.raw(node.c[0], node.c[1], p);
          else if (["html", "html5"].includes(node.c[0])) this.add(node.c[1]);
          break;
        case "Span": {
          const taskState = taskListState(node);
          if (taskState !== undefined) {
            this.add(taskState ? '<input type="checkbox" checked="" />' : '<input type="checkbox" />');
            break;
          }
          this.add("<span"); this.attrs(node.c[0]); this.add(">"); await this.inlines(node.c[1], `${p}.c[1]`); this.add("</span>"); break;
        }
        case "Link": case "Image": {
          const image = node.t === "Image";
          let targetUrl = this.url(node.c[2][0]);
          if (image && (this.context as { embedResources?: boolean }).embedResources) {
            const embedded = this.embeddedResources.get(node.c[2][0]);
            if (embedded) {
              const mime = embedded[0] === 0x89 && embedded[1] === 0x50 ? "image/png" : embedded[0] === 0xff && embedded[1] === 0xd8 ? "image/jpeg" : embedded[0] === 0x47 && embedded[1] === 0x49 ? "image/gif" : "application/octet-stream";
              let bin = "";
              for (let i = 0; i < embedded.length; i++) bin += String.fromCharCode(embedded[i]!);
              targetUrl = `data:${mime};base64,${btoa(bin)}`;
            }
          }
          this.add(image ? "<img" : "<a"); this.attribute(image ? "src" : "href", targetUrl);
          if(image) this.attribute("alt", this.plain(node.c[1]));
          if(node.c[2][1]) this.attribute("title", node.c[2][1]);
          if(node.c[0][2].some(([key]) => key === "title") && node.c[2][1]) this.fail("Duplicate HTML title attribute", p);
          this.attrs(node.c[0], node.c[0][0], image); this.add(">");
          if(!image) {await this.inlines(node.c[1], `${p}.c[1]`); this.add("</a>");} break;
        }
        case "Note": {
          const n = this.notes.length + 1, id = this.unique(`fn${n}`), ref = this.unique(`fnref${n}`);
          this.context.charge("references", 1); this.notes.push({blocks: node.c, id, ref, path: `${p}.c`});
          this.add('<a'); this.attribute("href", `#${id}`); this.attribute("id", ref); this.add(` class="footnote-ref" role="doc-noteref"><sup>${n}</sup></a>`); break;
        }
      }
    }
  }
  async caption(c: Caption, path: string): Promise<void> {
    if(c[1].length) await this.blocks(c[1], `${path}[1]`);
    else if(c[0]) await this.inlines(c[0], `${path}[0]`);
  }
  async rows(rows: readonly Row[], cols: readonly ColSpec[], path: string, header: boolean, rowHeads = 0): Promise<void> {
    let current = -1;
    for(const placed of placeRows(rows, cols.length, path, rowHeads)) {
      if (this.context.sinceYield !== undefined && this.context.sinceYield < 255) this.context.checkpoint(); else await this.context.cooperate(); if(!placed) continue;
      while(current < placed.row) {if(current >= 0) this.add("</tr>\n"); current++; this.add("<tr"); this.attrs(rows[current]![0]); this.add(">\n");}
      const cell = placed.cell, head = header || placed.column < rowHeads || cell[0][2].some(([name, value]) => name === "role" && ["rowheader", "columnheader"].includes(value.trim()) || name === "scope" && ["row", "col", "rowgroup", "colgroup"].includes(value.trim().toLowerCase())), tag = head ? "th" : "td";
      this.add(`<${tag}`);
      if(cell[3] !== 1) this.attribute("colspan", String(cell[3]));
      if(cell[2] !== 1) this.attribute("rowspan", String(cell[2]));
      this.attrs(cell[0]);
      const align = alignment[cell[1] === "AlignDefault" ? cols[placed.column]![0] : cell[1]];
      if(align) this.attribute("style", `text-align: ${align};`);
      this.add(">"); await this.blocks(cell[4], `${placed.path}[4]`); this.add(`</${tag}>\n`);
    }
    while(current < rows.length - 1) {if(current >= 0) this.add("</tr>\n"); current++; this.add("<tr"); this.attrs(rows[current]![0]); this.add(">\n");}
    if(current >= 0) this.add("</tr>\n");
  }
  async table(node: Extract<Block, {t: "Table"}>, p: string): Promise<void> {
    const t = node.c; this.add("<table"); this.attrs(t[0]);
    const width = t[2].reduce((sum,[,w]) => sum + (w.t === "ColWidth" ? w.c : 0), 0);
    if(width > 0 && width < 1) this.attribute("style", `width:${htmlTablePercent(width)}%;`);
    this.add(">\n");
    if(t[1][1].length || t[1][0]?.length) {this.add("<caption>"); await this.caption(t[1], `${p}.c[1]`); this.add("</caption>\n");}
    if(t[2].some(([,w]) => w.t === "ColWidth")) {
      this.add("<colgroup>\n");
      for(const [,w] of t[2]) this.add(w.t === "ColWidth" ? `<col style="width: ${Math.trunc(100 * w.c)}%" />\n` : "<col />\n");
      this.add("</colgroup>\n");
    }
    if(t[3][1].length) {this.add("<thead"); this.attrs(t[3][0]); this.add(">\n"); await this.rows(t[3][1], t[2], `${p}.c[3][1]`, true); this.add("</thead>\n");}
    for(const [i, body] of t[4].entries()) {this.add("<tbody"); this.attrs(body[0]); this.add(">\n"); await this.rows(body[2], t[2], `${p}.c[4][${i}][2]`, true); await this.rows(body[3], t[2], `${p}.c[4][${i}][3]`, false, body[1]); this.add("</tbody>\n");}
    if(t[5][1].length) {this.add("<tfoot"); this.attrs(t[5][0]); this.add(">\n"); await this.rows(t[5][1], t[2], `${p}.c[5][1]`, false); this.add("</tfoot>\n");}
    this.add("</table>\n");
  }
  async blocks(nodes: readonly Block[], path: string, listItem = false): Promise<void> {
    for(const [i, node] of nodes.entries()) {
      if (this.context.sinceYield !== undefined && this.context.sinceYield < 255) this.context.checkpoint(); else await this.context.cooperate(); const p = `${path}[${i}]`;
      switch(node.t) {
        case "Plain": case "Para": {
          const checked = listItem && !i ? taskListItemState(node) : undefined;
          if (node.t === "Para") this.add("<p>");
          if (checked !== undefined) this.add(checked ? '<label><input type="checkbox" checked="" />' : '<label><input type="checkbox" />');
          await this.inlines(node.c, `${p}.c`, checked === undefined ? 0 : 2);
          if (checked !== undefined) this.add("</label>");
          const newline = listItem ? i + 1 < nodes.length : node.t === "Para";
          if (node.t === "Para") this.add(newline ? "</p>\n" : "</p>");
          else if (newline) this.add("\n");
          break;
        }
        case "CodeBlock": {
          const [attr, source] = node.c, language = this.context.highlightStyle === "none" ? undefined : codeLanguage(attr[1]);
          if (!language) {this.add("<pre"); this.attrs(attr, attr[0], false, true); this.add("><code>"); this.escape(source, false, true); this.add("</code></pre>\n"); break;}
          const id = attr[0] || this.unique(`cb${++this.codeCount}`);
          this.add('<div class="sourceCode"'); this.attribute("id", id); this.add("><pre");
          const classes = ["sourceCode", ...attr[1].map(name => name === "numberLines" ? "numberSource" : codeLanguage([name]) === language ? language : name)];
          this.attrs(["", classes, attr[2]], "", false, true); this.add('><code'); this.attribute("class", `sourceCode ${language}`); this.add(">");
          let line = 0, open = false;
          for (const token of highlightCode(source, language, this.context)) {
            const parts = token.text.split("\n");
            for (const [index, part] of parts.entries()) {
              if (index) {if (open) this.add("</span>"); this.add("\n"); open = false;}
              if (!part && index === parts.length - 1) continue;
              if (!open) {
                const anchor = this.unique(`${id}-${++line}`);
                this.add("<span"); this.attribute("id", anchor); this.add("><a"); this.attribute("href", `#${anchor}`); this.add(' aria-hidden="true" tabindex="-1"></a>'); open = true;
              }
              if (part) {if (token.kind) this.add(`<span class="${token.kind}">`); this.escape(part); if (token.kind) this.add("</span>");}
            }
          }
          if (open) this.add("</span>");
          this.add("</code></pre></div>\n"); break;
        }
        case "RawBlock":
          if (this.context.rawContent === undefined && ["html", "html5"].includes(node.c[0])) this.add(node.c[1]);
          else this.raw(node.c[0], node.c[1], p);
          this.add("\n"); break;
        case "Header": {
          const section = this.sectionByNode.get(node) ?? this.section(node);
          const id = section.id, level = Math.min(node.c[0], 6);
          this.add(`<h${level}`); this.attrs(node.c[1], id);
          if (this.context.numberSections && section.number) this.attribute("data-number", section.number);
          this.add(">");
          if (this.context.numberSections && section.number) {this.add('<span class="header-section-number">'); this.escape(section.number); this.add("</span> ");}
          await this.inlines(node.c[2], `${p}.c[2]`); this.add(`</h${level}>\n`); break;
        }
        case "HorizontalRule": this.add("<hr />\n"); break;
        case "BlockQuote": case "Div": {
          const tag = node.t === "Div" ? node.c[0][1].includes("section") ? "section" : "div" : "blockquote";
          this.add(`<${tag}`);
          if(node.t === "Div") this.attrs(tag === "section" ? [node.c[0][0], node.c[0][1].filter(name => name !== "section"), node.c[0][2]] : node.c[0]);
          this.add(node.t === "Div" ? ">" : node.c.length ? ">\n" : ">\n\n");
          await this.blocks(node.t === "Div" ? node.c[1] : node.c, node.t === "Div" ? `${p}.c[1]` : `${p}.c`); this.add(`</${tag}>\n`); break;
        }
        case "BulletList": case "OrderedList": {
          const ordered = node.t === "OrderedList", tag = ordered ? "ol" : "ul"; this.add(`<${tag}`);
          if(ordered) {if(node.c[0][0] !== 1) this.attribute("start", String(node.c[0][0])); if(numbering[node.c[0][1]]) this.attribute("type", numbering[node.c[0][1]]);}
          const items = ordered ? node.c[1] : node.c;
          if (!ordered && items.every(item => taskListItemState(item[0]) !== undefined)) this.add(' class="task-list"');
          this.add(">\n");
          for(const [j, item] of items.entries()) {this.add("<li>"); await this.blocks(item, `${p}.c${ordered ? "[1]" : ""}[${j}]`, true); this.add("</li>\n");}
          this.add(listItem && i + 1 === nodes.length ? `</${tag}>` : `</${tag}>\n`); break;
        }
        case "DefinitionList": this.add("<dl>\n"); for(const [j, [term, defs]] of node.c.entries()) {this.add("<dt>"); await this.inlines(term, `${p}.c[${j}][0]`); this.add("</dt>\n"); for(const [k, def] of defs.entries()) {this.add("<dd>"); await this.blocks(def, `${p}.c[${j}][1][${k}]`); this.add("</dd>\n");}} this.add("</dl>\n"); break;
        case "LineBlock": this.add('<div class="line-block">'); for(const [j, line] of node.c.entries()) {if(j) this.add("<br>"); await this.inlines(line, `${p}.c[${j}]`);} this.add("</div>\n"); break;
        case "Figure": {
          const body = node.c[2], caption = node.c[1][1];
          const image = body.length === 1 && body[0]!.t === "Plain" && body[0]!.c.length === 1 ? body[0]!.c[0] : undefined;
          const duplicate = image?.t === "Image" && caption.length > 0 &&
            caption.every(block => block.t === "Plain" || block.t === "Para") &&
            caption.map(block => (block.t === "Plain" || block.t === "Para" ? this.plain(block.c) : "")).join("") === this.plain(image.c[1]);
          this.add("<figure"); this.attrs(node.c[0]); this.add(">"); await this.blocks(body, `${p}.c[2]`);
          this.add(duplicate ? '<figcaption aria-hidden="true">' : "<figcaption>");
          await this.caption(node.c[1], `${p}.c[1]`); this.add("</figcaption></figure>\n"); break;
        }
        case "Table": await this.table(node, p); break;
      }
    }
  }
  section(node: Extract<Block, {t: "Header"}>): {id: string; number: string} {
    const text = this.plain(node.c[2]).toLowerCase(); let base = node.c[1][0];
    if (!base) {for (const ch of text) {this.context.checkpoint(); if (ch === " " || ch === "\n") base += "-"; else if (!"!\"#$%&'()*+,./:;<=>?@[\\]^`{|}~".includes(ch)) base += ch;} if (!base) base = "section";}
    const id = this.unique(base, node.c[1][0] ? this.headings : this.reserved);
    this.headings.add(id);
    let number = "";
    if (!node.c[1][1].includes("unnumbered")) {
      const level = Math.min(node.c[0], 6);
      this.counters[level - 1]!++;
      this.counters.fill(0, level);
      number = this.counters.slice(0, level).join(".");
    }
    return {id, number};
  }
  async contents(): Promise<void> {
    this.add('<nav id="TOC" role="doc-toc">\n<ul>\n');
    const levels: number[] = [];
    for (const {node, id, number} of this.sections) {
      if (node.c[0] > (this.context.tocDepth ?? 3) || node.c[1][1].includes("unlisted")) continue;
      if (this.context.sinceYield !== undefined && this.context.sinceYield < 255) this.context.checkpoint(); else await this.context.cooperate();
      const level = node.c[0];
      if (levels.length && level > levels[levels.length - 1]!) this.add("<ul>\n");
      else if (levels.length) {
        this.add("</li>\n");
        while (levels.length > 1 && level < levels[levels.length - 1]!) {this.add("</ul>\n</li>\n"); levels.pop();}
        levels.pop();
      }
      levels.push(level);
      this.add('<li><a'); this.attribute("href", this.url(`#${id}`)); this.add(">");
      if (this.context.numberSections && number) {this.add('<span class="toc-section-number">'); this.escape(number); this.add("</span> ");}
      this.escape(this.plain(node.c[2])); this.add("</a>");
    }
    if (levels.length) this.add("</li>\n");
    while (levels.length > 1) {this.add("</ul>\n</li>\n"); levels.pop();}
    this.add("</ul>\n</nav>\n");
  }
  meta(value: MetaValue | undefined, key: string): string | undefined {
    if(value === undefined) return undefined;
    if(value.t === "MetaString") return value.c;
    if(value.t === "MetaInlines") return this.plain(value.c);
    this.fail(`${key} metadata must be text or inlines`, undefined, "E_OPTION");
  }
  fragment(): string {
    this.context.charge("retainedBytes", this.length * 2);
    return this.chunks.join("");
  }
  async write(document: Document): Promise<SerializedDocument> {
    for (const r of document.resources) this.embeddedResources.set(r.id, r.bytes);
    this.reserve(document.blocks);
    if (this.context.toc) {
      const visit = async (value: unknown): Promise<void> => {
        if (this.context.sinceYield !== undefined && this.context.sinceYield < 255) this.context.checkpoint(); else await this.context.cooperate();
        if (!value || typeof value !== "object") return;
        if ("t" in value && value.t === "Header") {
          const node = value as Extract<Block, {t: "Header"}>;
          const section = this.section(node);
          this.context.charge("references", 1); this.context.charge("retainedBytes", (section.id.length + section.number.length) * 2);
          this.sections.push({node, ...section}); this.sectionByNode.set(node, section);
        }
        for (const child of Object.values(value)) await visit(child);
      };
      await visit(document.blocks);
    }
    const title = this.meta(document.metadata.title, "title") ?? "";
    const lang = this.meta(document.metadata.lang, "lang") ?? document.language;
    const dir = this.meta(document.metadata.dir, "dir") ?? document.direction;
    if(dir !== undefined && !["ltr", "rtl", "auto"].includes(dir)) this.fail("Invalid dir metadata", undefined, "E_OPTION");
    if(this.context.standalone) {
      this.add('<!DOCTYPE html>\n<html'); if(lang !== undefined) this.attribute("lang", lang); if(dir !== undefined) this.attribute("dir", dir);
      this.add('>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>'); this.escape(title); this.add("</title>\n"); if (this.highlighted) this.add(highlightStylesheet(this.context.highlightStyle));
      for (const path of this.context.css ?? []) {this.add('<link rel="stylesheet"'); this.attribute("href", this.url(path)); this.add(">\n");}
       this.add("</head>\n<body>\n");
    }
    if (this.context.toc && this.context.standalone) await this.contents();
    await this.blocks(document.blocks, "$.blocks");
    if(this.notes.length) {
      this.add('<section id="footnotes" class="footnotes footnotes-end-of-document" role="doc-endnotes">\n<hr />\n<ol>\n');
      for(let i = 0; i < this.notes.length; i++) {
        const note = this.notes[i]!, last = note.blocks.at(-1);
        this.add("<li"); this.attribute("id", note.id); this.add(">");
        if (last?.t === "Para") {
          await this.blocks(note.blocks.slice(0, -1), note.path);
          this.add("<p>"); await this.inlines(last.c, `${note.path}[${note.blocks.length - 1}].c`);
        } else await this.blocks(note.blocks, note.path);
        this.add("<a"); this.attribute("href", `#${note.ref}`); this.add(' class="footnote-back" role="doc-backlink">↩</a>');
        if (last?.t === "Para") this.add("</p>");
        this.add("</li>\n");
      }
      this.add("</ol>\n</section>\n");
    }
    if(this.context.standalone) this.add("</body>\n</html>\n");
    this.context.charge("retainedBytes", this.length * 2); return {kind: "text", text: this.chunks.join("")};
  }
}
export async function writeHtml5(document: Document, context: AdapterContext): Promise<SerializedDocument> {
  return new HtmlWriter(context).write(document);
}

export async function writeHtmlMetadata(value: MetaValue, context: AdapterContext): Promise<MetadataValue> {
  await context.cooperate();
  if (value.t === "MetaBool") return value.c;
  if (value.t === "MetaList") {
    const result: MetadataValue[] = [];
    for (const item of value.c) result.push(await writeHtmlMetadata(item, context));
    return result;
  }
  if (value.t === "MetaMap") {
    const result: Record<string, MetadataValue> = {};
    for (const [key, item] of Object.entries(value.c)) result[key] = await writeHtmlMetadata(item, context);
    return result;
  }
  const writer = new HtmlWriter(context);
  if (value.t === "MetaString") writer.escape(value.c);
  else if (value.t === "MetaInlines") await writer.inlines(value.c, "$.metadata");
  else await writer.blocks(value.c, "$.metadata");
  const rendered = writer.fragment();
  return value.t === "MetaBlocks" ? rendered.replace(/\n$/, "") : rendered;
}
