import type { Work } from "./shared.js";

interface Node { terminal: boolean; readonly children: Map<string, Node>; }

/** Normalized absolute targets, retaining component names rather than full prefixes. */
export class PathIndex {
  private readonly root: Node = { terminal: false, children: new Map() };

  constructor(private readonly work: Work) {}

  private async walk(path: string, insert: boolean): Promise<Node | undefined> {
    const { work } = this;
    await work.charge(1);
    let node = this.root, start = 1;
    for (let end = 1; end <= path.length; end++) {
      if (work.due) await work.checkpoint();
      work.step();
      if (end < path.length && path[end] !== "/") continue;
      // Admit the component slice and hash lookup before either allocation/work.
      await work.charge((end - start) * 2 + 1);
      const name = path.slice(start, end);
      let child = node.children.get(name);
      if (!child) {
        if (!insert) return undefined;
        await work.charge(name.length + 2);
        child = { terminal: false, children: new Map() };
        node.children.set(name, child);
      }
      node = child;
      if (!insert && node.terminal) return node;
      start = end + 1;
    }
    return node;
  }

  async overlaps(path: string): Promise<boolean> {
    // A retained node is either an exact target, an ancestor target encountered
    // during the walk, or a prefix with at least one previously inserted descendant.
    return await this.walk(path, false) !== undefined;
  }

  async add(path: string): Promise<void> {
    const node = (await this.walk(path, true))!;
    this.work.step();
    node.terminal = true;
    await this.work.checkpoint();
  }
}
