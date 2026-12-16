import { PagedStorage } from "@poe-code/safe-fs/storage";
import { Builder, type Budget } from "./budget.js";
import type { HtmlNode } from "./parser.js";
import { trimText } from "./text.js";
import { TextStore } from "./stored-text.js";
import { StoredTree } from "./stored-tree.js";
import { StoredRenderer } from "./stored-render.js";

/** In-memory parser clients share the command's renderer and resource limits. */
export class Renderer {
  constructor(readonly budget: Budget) {}

  async children(node: HtmlNode, maximum = this.budget.limits.maxOutputBytes - this.budget.output): Promise<string> {
    const storage = new PagedStorage(this.budget.context);
    const text = new TextStore(storage, work => { this.budget.work(work); return this.budget.checkpoint(); });
    const tree = new StoredTree(storage, text);
    try {
      const root = await tree.create(node.tag), sink = tree.sink(root);
      const pending = [{ node, index: 0 }];
      while (pending.length) {
        this.budget.work(1); const checkpoint = this.budget.checkpoint(); if (checkpoint) await checkpoint;
        const frame = pending.at(-1)!, child = frame.node.children[frame.index++];
        if (!child) {
          pending.pop();
          if (pending.length) await sink({ type: "close", tag: frame.node.tag });
        } else if (child.tag === "text") await sink({ type: "text", text: child.text ?? "" });
        else {
          await sink({ type: "open", tag: child.tag, attributes: child.attributes });
          pending.push({ node: child, index: 0 });
        }
      }
      const result = new Builder(this.budget, maximum);
      for await (const chunk of text.chunks(await new StoredRenderer(tree, this.budget).children(root, maximum))) result.append(chunk);
      return result.finish();
    } finally { await storage.close(); }
  }

  async document(root: HtmlNode): Promise<string> {
    const output = await trimText(await this.children(root), this.budget);
    if (!output) return "";
    const result = new Builder(this.budget);
    result.append(output); result.append("\n");
    return result.finish();
  }
}
