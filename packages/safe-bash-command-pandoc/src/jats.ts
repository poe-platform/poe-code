import {SaxesParser} from "saxes";
import type {Block, Inline} from "./ast-types.js";
import type {ReaderCapability, WriterCapability} from "./types.js";
import {PandocError} from "./errors.js";

interface Element {name: string; attributes: Record<string, string>; children: (Element | string)[]}
const attr = ["", [], []] as const;
export const jatsReader: ReaderCapability = {
  format: "jats",
  async read(input, context) {
    const fail = (message: string): never => {throw new PandocError("E_PARSE", context.operation ?? "read", message, "jats");};
    const root: Element = {name: "root", attributes: {}, children: []}, stack = [root];
    const parser = new SaxesParser({xmlns: false, fragment: true}); let nodes = 0;
    parser.on("error", error => fail(error.message));
    parser.on("doctype", () => fail("JATS DTD declarations are not supported"));
    parser.on("opentag", tag => {
      context.bound("xmlDepth", stack.length); context.bound("xmlNodes", ++nodes);
      context.charge("references", 1); context.charge("retainedBytes", 64);
      const element: Element = {name: tag.name, attributes: tag.attributes, children: []};
      stack.at(-1)!.children.push(element); stack.push(element);
    });
    parser.on("closetag", () => {stack.pop();});
    parser.on("text", text => {context.charge("retainedBytes", text.length * 2); context.charge("references", 1); stack.at(-1)!.children.push(text);});
    parser.on("cdata", text => {context.charge("retainedBytes", text.length * 2); context.charge("references", 1); stack.at(-1)!.children.push(text);});
    const text = input.text ?? await context.decodeUtf8([input.bytes]);
    for (let offset = 0; offset < text.length; offset += 1024) {await context.cooperate(1024); parser.write(text.slice(offset, offset + 1024));}
    parser.close();
    const unsupported = (name: string): never => {throw new PandocError("E_UNSUPPORTED_FEATURE", context.operation ?? "read", `Unsupported JATS element: ${name}`, "jats");};
    const inline = async (children: (Element | string)[]): Promise<Inline[]> => {
      const result: Inline[] = [];
      for (const child of children) {
        await context.cooperate();
        if (typeof child === "string") {
          for (const part of child.split(/(\s+)/)) if (part) result.push(/^\s+$/.test(part) ? {t: "Space"} : {t: "Str", c: part});
          continue;
        }
        const styles = {bold: "Strong", italic: "Emph", underline: "Underline", strike: "Strikeout", sup: "Superscript", sub: "Subscript", sc: "SmallCaps"} as const;
        if (Object.hasOwn(styles, child.name)) result.push({t: styles[child.name as keyof typeof styles], c: await inline(child.children)});
        else if (child.name === "monospace") result.push({t: "Code", c: [attr, plain(child)]});
        else if (child.name === "break") result.push({t: "LineBreak"});
        else if (child.name === "ext-link" || child.name === "uri" || child.name === "xref") result.push({t: "Link", c: [attr, await inline(child.children), [child.name === "xref" ? "#" + (child.attributes.rid ?? "") : child.attributes["xlink:href"] ?? plain(child), ""]]});
        else unsupported(child.name);
      }
      return result;
    };
    const plain = (element: Element): string => element.children.map(child => typeof child === "string" ? child : plain(child)).join("");
    const metadata: Record<string, {t: "MetaInlines"; c: Inline[]}> = {};
    const blocks = async (children: (Element | string)[], level = 0, id = ""): Promise<Block[]> => {
      context.bound("depth", level); const result: Block[] = [];
      for (const child of children) {
        await context.cooperate();
        if (typeof child === "string") {if (child.trim()) fail("Unexpected JATS block text"); continue;}
        if (["article", "body", "back", "front", "article-meta"].includes(child.name)) result.push(...await blocks(child.children, level));
        else if (child.name === "title-group") {
          for (const title of child.children) if (typeof title !== "string" && title.name === "article-title") metadata.title = {t: "MetaInlines", c: await inline(title.children)};
        } else if (child.name === "sec") result.push(...await blocks(child.children, level + 1, child.attributes.id ?? ""));
        else if (child.name === "title") result.push({t: "Header", c: [Math.max(1, level), [id, [], []], await inline(child.children)]});
        else if (child.name === "p") result.push({t: "Para", c: await inline(child.children)});
        else if (child.name === "disp-quote") result.push({t: "BlockQuote", c: await blocks(child.children, level)});
        else if (child.name === "code" || child.name === "preformat") result.push({t: "CodeBlock", c: [["", child.attributes.language ? [child.attributes.language] : [], []], plain(child)]});
        else if (child.name === "list") {
          const items: Block[][] = [];
          for (const item of child.children) {if (typeof item === "string") {if (item.trim()) fail("Invalid list text"); continue;} if (item.name !== "list-item") unsupported(item.name); items.push(await blocks(item.children, level));}
          result.push(child.attributes["list-type"] === "order" ? {t: "OrderedList", c: [[1, "Decimal", "Period"], items]} : {t: "BulletList", c: items});
        } else unsupported(child.name);
      }
      return result;
    };
    return {blocks: await blocks(root.children), metadata, resources: []};
  }
};

export const jatsWriter: WriterCapability = {
  format: "jats",
  async write(document, context) {
    const chunks: string[] = []; let length = 0;
    const add = (text: string): void => {context.checkpoint(text.length + 1); length += text.length; context.bound("outputBytes", length); context.charge("retainedBytes", text.length * 2); chunks.push(text);};
    const escape = (text: string): void => add(text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"));
    const fail = (name: string): never => {throw new PandocError("E_UNSUPPORTED_FEATURE", context.operation ?? "write", `Unsupported JATS ${name}`, "jats");};
    const inline = async (nodes: readonly Inline[]): Promise<void> => {
      for (const node of nodes) {
        await context.cooperate();
        const styles = {Strong: "bold", Emph: "italic", Underline: "underline", Strikeout: "strike", Superscript: "sup", Subscript: "sub", SmallCaps: "sc"} as const;
        if (node.t === "Str") escape(node.c);
        else if (node.t === "Space" || node.t === "SoftBreak") add(" ");
        else if (node.t === "LineBreak") add("<break/>");
        else if (node.t === "Strong" || node.t === "Emph" || node.t === "Underline" || node.t === "Strikeout" || node.t === "Superscript" || node.t === "Subscript" || node.t === "SmallCaps") {add('<' + styles[node.t] + '>'); await inline(node.c); add('</' + styles[node.t] + '>');}
        else if (node.t === "Code") {add("<monospace>"); escape(node.c[1]); add("</monospace>");}
        else if (node.t === "Link") {add('<ext-link ext-link-type="uri" xlink:href="'); escape(node.c[2][0]); add('">'); await inline(node.c[1]); add('</ext-link>');}
        else if (node.t === "RawInline" && context.rawContent === "escape") escape(node.c[1]);
        else fail(node.t);
      }
    };
    const blocks = async (nodes: readonly Block[]): Promise<void> => {
      const sections: number[] = [];
      for (const node of nodes) {
        await context.cooperate();
        if (node.t === "Header") {
          while (sections.length && sections.at(-1)! >= node.c[0]) {add("</sec>\n"); sections.pop();}
          add('<sec'); if (node.c[1][0]) {add(' id="'); escape(node.c[1][0]); add('"');} add('>\n<title>'); await inline(node.c[2]); add("</title>\n"); sections.push(node.c[0]);
        } else if (node.t === "Para" || node.t === "Plain") {add("<p>"); await inline(node.c); add("</p>\n");}
        else if (node.t === "CodeBlock") {add('<code'); if (node.c[0][1][0]) {add(' language="'); escape(node.c[0][1][0]); add('"');} add('>'); escape(node.c[1]); add('</code>\n');}
        else if (node.t === "BlockQuote") {add("<disp-quote>\n"); await blocks(node.c); add("</disp-quote>\n");}
        else if (node.t === "BulletList" || node.t === "OrderedList") {
          if (node.t === "OrderedList" && node.c[0][0] !== 1) fail("list start");
          add('<list list-type="' + (node.t === "BulletList" ? "bullet" : "order") + '">\n');
          for (const item of node.t === "BulletList" ? node.c : node.c[1]) {add("<list-item>\n"); await blocks(item); add("</list-item>\n");}
          add("</list>\n");
        } else if (node.t === "RawBlock" && context.rawContent === "escape") {add("<p>"); escape(node.c[1]); add("</p>\n");}
        else fail(node.t);
      }
      while (sections.length) {add("</sec>\n"); sections.pop();}
    };
    if (context.standalone) {
      add('<?xml version="1.0" encoding="UTF-8"?>\n<article xmlns:xlink="http://www.w3.org/1999/xlink">\n');
      const title = document.metadata.title;
      if (title) {add('<front><article-meta><title-group><article-title>'); if (title.t === 'MetaString') escape(title.c); else if (title.t === 'MetaInlines') await inline(title.c); else fail('title'); add('</article-title></title-group></article-meta></front>\n');}
      add('<body>\n');
    }
    await blocks(document.blocks);
    if (context.standalone) add('</body>\n</article>\n');
    return {kind: "text", text: chunks.join("")};
  }
};
