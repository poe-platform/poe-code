import {headingIdentifier} from "./heading-attributes.js";
import type {Block, Inline} from "./ast-types.js";
import type {AdapterContext, ReaderCapability, WriterCapability} from "./types.js";
import {PandocError} from "./errors.js";

type Format = "org" | "man" | "typst";
const attr = ["", [], []] as const;
function fail(context: AdapterContext, format: Format, message: string): never {
  throw new PandocError("E_UNSUPPORTED_FEATURE", context.operation ?? "read", message, format);
}

async function inlines(text: string, format: Format, context: AdapterContext, depth = 0): Promise<Inline[]> {
  context.bound("depth", depth);
  const result: Inline[] = [];
  let plain = "";
  const flush = (): void => {if (plain) {context.charge("retainedBytes", plain.length * 2); result.push({t: "Str", c: plain}); plain = "";}};
  for (let i = 0; i < text.length;) {
    await context.cooperate();
    const c = text[i]!;
    if (c === " " || c === "\t" || c === "\n") {flush(); if (result.at(-1)?.t !== "Space") result.push({t: "Space"}); i++; continue;}
    if (format === "org" && text.startsWith("[[", i)) {
      const end = text.indexOf("]]", i + 2);
      if (end >= 0) {
        flush(); const inside = text.slice(i + 2, end), split = inside.indexOf("]["), target = split < 0 ? inside : inside.slice(0, split);
        result.push({t: "Link", c: [attr, await inlines(split < 0 ? target : inside.slice(split + 2), format, context, depth + 1), [target, ""]]}); i = end + 2; continue;
      }
    }
    if (format === "man" && text.startsWith("\\f", i)) {
      const font = /^\\f(?:\[([^\]]*)\]|\((..)|(.))/.exec(text.slice(i));
      if (font) {
        const name = font[1] ?? font[2] ?? font[3]!;
        if (["", "R", "P"].includes(name)) {i += font[0].length; continue;}
        const endMatch = /\\f(?:\[(?:|R|P)\]|[RP])/.exec(text.slice(i + font[0].length));
        const end = endMatch ? i + font[0].length + endMatch.index : text.length;
        const value = text.slice(i + font[0].length, end); flush();
        if (name === "B" || name === "I") result.push({t: name === "B" ? "Strong" : "Emph", c: await inlines(value, format, context, depth + 1)});
        else if (name === "CR" || name === "CW") result.push({t: "Code", c: [attr, value]});
        else fail(context, format, `Unsupported roff font: ${name}`);
        i = end + (endMatch?.[0].length ?? 0); continue;
      }
    }
    if (c === "\\") {
      if (format === "man") {
        const escape = text.slice(i, i + 2);
        if (escape === "\\&") {i += 2; continue;}
        if (escape === "\\e") {plain += "\\"; i += 2; continue;}
        if (escape === "\\-") {plain += "-"; i += 2; continue;}
        if (escape === "\\~" || escape === "\\ ") {plain += "\u00a0"; i += 2; continue;}
        if (text.startsWith("\\(bu", i)) {plain += "•"; i += 4; continue;}
        fail(context, format, "Unsupported roff escape");
      }
      if (format === "typst" && i + 1 < text.length) {plain += text[i + 1]; i += 2; continue;}
    }
    if (format === "typst" && c === "#") {
      const call = /^#(strong|emph|underline|strike|super|sub|smallcaps)\[/.exec(text.slice(i));
      if (call) {
        let end = i + call[0].length, nesting = 1;
        for (; end < text.length; end++) {
          await context.cooperate();
          if (text[end] === "\\") {end++; continue;}
          if (text[end] === '[') nesting++;
          if (text[end] === ']' && --nesting === 0) break;
          context.bound("depth", depth + nesting);
        }
        if (nesting) throw new PandocError("E_PARSE", context.operation ?? "read", "Unclosed Typst content", format);
        const styles = {strong: "Strong", emph: "Emph", underline: "Underline", strike: "Strikeout", super: "Superscript", sub: "Subscript", smallcaps: "SmallCaps"} as const;
        flush(); result.push({t: styles[call[1] as keyof typeof styles], c: await inlines(text.slice(i + call[0].length, end), format, context, depth + 1)}); i = end + 1; continue;
      }
    }
    if (format !== "man") {
      const styles: Record<string, "Strong" | "Emph" | "Underline" | "Strikeout" | "Code"> = format === "org"
        ? {"*": "Strong", "/": "Emph", "_": "Underline", "+": "Strikeout", "=": "Code", "~": "Code"}
        : {"*": "Strong", "_": "Emph", "`": "Code"};
      const style = styles[c];
      if (style && (i === 0 || /[\s([{]/.test(text[i - 1]!))) {
        const end = text.indexOf(c, i + 1);
        if (end > i + 1) {
          flush(); const value = text.slice(i + 1, end);
          result.push(style === "Code" ? {t: "Code", c: [attr, value]} : {t: style, c: await inlines(value, format, context, depth + 1)});
          i = end + 1; continue;
        }
      }
      if (format === "typst" && c === "#") fail(context, format, "Typst code evaluation is not available");
      if (format === "typst" && c === "$") fail(context, format, "Typst math requires a math reader");
    }
    plain += c; i++;
  }
  flush(); context.charge("references", result.length); return result;
}

export function textReader(format: Format): ReaderCapability {
  return {format, async read(input, context) {
    const text = input.text ?? await context.decodeUtf8([input.bytes]);
    const lines = text.split("\n"); context.charge("references", lines.length); context.charge("retainedBytes", text.length * 2);
    const blocks: Block[] = [], paragraph: string[] = [], identifiers = new Set<string>();
    const metadata: Record<string, {t: "MetaInlines"; c: Inline[]}> = {};
    const flush = async (): Promise<void> => {if (paragraph.length) {blocks.push({t: "Para", c: await inlines(paragraph.join("\n"), format, context)}); paragraph.length = 0;}};
    for (let i = 0; i < lines.length; i++) {
      await context.cooperate(); const line = lines[i]!;
      if (!line.trim()) {await flush(); continue;}
      const heading = format === "org" ? /^(\*+)\s+(.+)$/.exec(line) : format === "typst" ? /^(=+)\s+(.+)$/.exec(line) : /^\.(SH|SS)\s+(.+)$/.exec(line);
      if (heading) {
        await flush(); const title = format === "man" ? heading[2]!.replace(/^"|"$/g, "") : heading[2]!;
        const content = await inlines(title, format, context);
        let id = "";
        if (format !== "typst") {const base = headingIdentifier(content, context); id = base; for (let suffix = 1; identifiers.has(id); suffix++) {context.checkpoint(); id = base + "-" + suffix;} identifiers.add(id);}
        blocks.push({t: "Header", c: [format === "man" ? heading[1] === "SH" ? 1 : 2 : heading[1]!.length, [id, [], []], content]}); continue;
      }
      const orgMeta = format === "org" ? /^#\+(TITLE|AUTHOR|DATE):\s*(.*)$/i.exec(line) : null;
      if (orgMeta) {metadata[orgMeta[1]!.toLowerCase()] = {t: "MetaInlines", c: await inlines(orgMeta[2]!, format, context)}; continue;}
      const fence = format === "org" ? /^#\+begin_(src|example|quote)\b\s*(.*)$/i.exec(line) : format === "typst" ? /^(`{3,})(.*)$/.exec(line) : /^\.(nf|EX)$/.exec(line);
      if (fence) {
        await flush(); const body: string[] = [];
        const closing = format === "org" ? "#+end_" + fence[1]!.toLowerCase() : format === "typst" ? fence[1]! : fence[1] === "EX" ? ".EE" : ".fi";
        while (++i < lines.length && lines[i]!.trim().toLowerCase() !== closing.toLowerCase()) {body.push(lines[i]!); await context.cooperate();}
        if (i === lines.length) throw new PandocError("E_PARSE", context.operation ?? "read", "Unclosed code or quote block", format);
        if (format === "org" && fence[1]!.toLowerCase() === "quote") {
          const nested = await textReader(format).read({...input, text: body.join("\n")}, context); blocks.push({t: "BlockQuote", c: nested.blocks});
        } else blocks.push({t: "CodeBlock", c: [["", fence[2]?.trim() ? [fence[2].trim()] : [], []], body.join("\n") + (format === "org" && body.length ? "\n" : "")]});
        continue;
      }
      const list = format === "man" ? null : /^(\s*)([-+]|\d+[.)])\s+(.*)$/.exec(line);
      if (list) {
        await flush(); const ordered = !["-", "+"].includes(list[2]!), items: Block[][] = [];
        let current = list;
        while (true) {
          items.push([{t: "Plain", c: await inlines(current[3]!, format, context)}]);
          const next = /^(\s*)([-+]|\d+[.)])\s+(.*)$/.exec(lines[i + 1] ?? "");
          if (!next || next[1] !== list[1] || !["-", "+"].includes(next[2]!) !== ordered) break;
          i++; current = next;
        }
        blocks.push(ordered ? {t: "OrderedList", c: [[parseInt(list[2]!, 10), "Decimal", "Period"], items]} : {t: "BulletList", c: items}); continue;
      }
      if (format === "man" && (line.startsWith(".") || line.startsWith("'"))) {
        await flush();
        if (/^\.(PP|P|LP|sp|br)\s*$/.test(line)) continue;
        if (line.startsWith('.\\"') || line.startsWith('.TH ')) continue;
        const styled = /^\.(B|I)\s+(.*)$/.exec(line);
        if (styled) {blocks.push({t: "Para", c: [{t: styled[1] === "B" ? "Strong" : "Emph", c: await inlines(styled[2]!.replace(/^"|"$/g, ""), format, context)}]}); continue;}
        fail(context, format, `Unsupported roff request: ${line.split(" ")[0]}`);
      }
      if (format === "org" && /^#\+/.test(line)) fail(context, format, "Unsupported Org directive");
      if (format === "org" && line.startsWith("# ")) continue;
      if (/^-{5,}\s*$/.test(line)) {await flush(); blocks.push({t: "HorizontalRule"}); continue;}
      paragraph.push(line);
    }
    await flush(); return {blocks, metadata, resources: []};
  }};
}

export function textWriter(format: Format): WriterCapability {
  return {format, async write(document, context) {
    const chunks: string[] = []; let length = 0;
    const add = (text: string): void => {context.checkpoint(text.length + 1); length += text.length; context.bound("outputBytes", length); context.charge("retainedBytes", text.length * 2); chunks.push(text);};
    const escape = (text: string): void => {
      if (format === "man") add(text.replace(/\\/g, "\\e").replace(/-/g, "\\-").replace(/(^|\n)([.'])/g, "$1\\&$2"));
      else if (format === "typst") add(text.replace(/[\\#*_`$<>=[\]@]/g, "\\$&"));
      else {
        // Org has no general backslash escape. Use its literal inline syntax
        // when prose would otherwise become emphasis or a directive.
        if (/[\n\r]/.test(text)) add(text.replace(/[\n\r]+/g, " "));
        else if (/[*/_+~=]/.test(text)) {
          const delimiter = text.includes("=") ? "~" : "=";
          if (text.includes(delimiter)) fail(context, format, "Org literal contains both verbatim delimiters");
          add(delimiter + text + delimiter);
        } else add(text);
      }
    };
    const inline = async (nodes: readonly Inline[]): Promise<void> => {
      for (const node of nodes) {
        await context.cooperate();
        if (node.t === "Str") escape(node.c);
        else if (node.t === "Space" || node.t === "SoftBreak") add(" ");
        else if (node.t === "LineBreak") add(format === "man" ? "\n.br\n" : "\\\n");
        else if (node.t === "Strong" || node.t === "Emph" || node.t === "Underline" || node.t === "Strikeout") {
          if (format === "man" && node.t !== "Strong" && node.t !== "Emph") fail(context, format, `Unsupported ${node.t}`);
          const delimiter = format === "man" ? node.t === "Strong" ? "\\f[B]" : "\\f[I]" : format === "org" ? ({Strong: "*", Emph: "/", Underline: "_", Strikeout: "+"})[node.t] : "#" + ({Strong: "strong", Emph: "emph", Underline: "underline", Strikeout: "strike"})[node.t] + "[";
          add(delimiter); await inline(node.c); add(format === "man" ? "\\f[R]" : format === "typst" ? "]" : delimiter);
        } else if (node.t === "Code") {
          const delimiter = format === "org" ? "=" : "`";
          if (format === "man") {add("\\f[CR]"); escape(node.c[1]); add("\\f[]");}
          else {if (node.c[1].includes(delimiter)) fail(context, format, "Inline code contains its delimiter"); add(delimiter + node.c[1] + delimiter);}
        } else if (node.t === "Link" && format === "org") {
          if (/[[\]\n]/.test(node.c[2][0])) fail(context, format, "Unsupported link target");
          add("[[" + node.c[2][0] + "]["); await inline(node.c[1]); add("]]");
        } else if (node.t === "Quoted") {add(node.c[0] === "SingleQuote" ? "‘" : "“"); await inline(node.c[1]); add(node.c[0] === "SingleQuote" ? "’" : "”");}
        else if (node.t === "Span" && !node.c[0][0] && !node.c[0][1].length && !node.c[0][2].length) await inline(node.c[1]);
        else if (node.t === "RawInline" && context.rawContent === "escape") escape(node.c[1]);
        else fail(context, format, `Unsupported ${node.t}`);
      }
    };
    const blocks = async (nodes: readonly Block[], depth = 0): Promise<void> => {
      context.bound("depth", depth);
      for (const node of nodes) {
        await context.cooperate();
        if (node.t === "Para" || node.t === "Plain") {if (format === "man" && node.t === "Para") add(".PP\n"); await inline(node.c); add(node.t === "Para" ? "\n\n" : "\n");}
        else if (node.t === "Header") {
          if (format === "man" && node.c[0] > 2) fail(context, format, "Man headings support two levels");
          add(format === "man" ? node.c[0] === 1 ? ".SH " : ".SS " : (format === "org" ? "*" : "=").repeat(node.c[0]) + " "); await inline(node.c[2]); add("\n\n");
        } else if (node.t === "CodeBlock") {
          const language = node.c[0][1][0] ?? "";
          if (/[\r\n]/.test(language)) fail(context, format, "Invalid code language");
          if (format === "org") {if (/^#\+end_src\s*$/im.test(node.c[1])) fail(context, format, "Code contains closing Org directive"); add("#+begin_src" + (language ? " " + language : "") + "\n" + node.c[1] + "\n#+end_src\n\n");}
          else if (format === "typst") {let fence = "```"; while (node.c[1].includes(fence)) {fence += '`'; context.checkpoint();} add(fence + language + "\n" + node.c[1] + "\n" + fence + "\n\n");}
          else {add(".nf\n"); escape(node.c[1]); add("\n.fi\n\n");}
        } else if (node.t === "BulletList" || node.t === "OrderedList") {
          if (format === "man") fail(context, format, "Man list serialization requires a list macro profile");
          const items = node.t === "BulletList" ? node.c : node.c[1];
          for (const [i, item] of items.entries()) {
            if (item.length !== 1 || item[0]!.t !== "Plain" && item[0]!.t !== "Para") fail(context, format, "Unsupported nested list item");
            add(node.t === "BulletList" ? "- " : String(node.c[0][0] + i) + ". "); await inline(item[0]!.c); add("\n");
          }
          add("\n");
        } else if (node.t === "BlockQuote" && format === "org") {add("#+begin_quote\n"); await blocks(node.c, depth + 1); add("#+end_quote\n\n");}
        else if (node.t === "HorizontalRule" && format === "org") add("-----\n\n");
        else if (node.t === "RawBlock" && context.rawContent === "escape") {escape(node.c[1]); add("\n\n");}
        else fail(context, format, `Unsupported ${node.t}`);
      }
    };
    if (context.standalone && format === "org") for (const key of ["title", "author", "date"]) {
      const value = document.metadata[key]; if (!value) continue;
      add("#+" + key.toUpperCase() + ": ");
      if (value.t === "MetaString") escape(value.c); else if (value.t === "MetaInlines") await inline(value.c); else fail(context, format, `Unsupported ${key} metadata`);
      add("\n");
    }
    if (context.standalone && format === "man") add('.TH "" "1"\n');
    await blocks(document.blocks); return {kind: "text", text: chunks.join("").trimEnd() + "\n"};
  }};
}
