import type { DocumentBudget } from "./budget.js";
import type { Location } from "./location-token.js";

interface SelectionNode {
  children: Map<number, SelectionNode>;
  targets: number[];
}

/** Story-local path join; selection order determines precedence for overlapping ranges. */
export class TextSelectionIndex {
  readonly #stories = new Map<string, SelectionNode>();

  constructor(private readonly selected: readonly Location[], private readonly budget: DocumentBudget) {
    for (const [index, target] of selected.entries()) {
      budget.charge("work", target.value.path.length + 1);
      let node = this.#stories.get(target.value.story);
      if (!node) {
        budget.charge("retainedBytes", 128);
        node = { children: new Map(), targets: [] };
        this.#stories.set(target.value.story, node);
      }
      for (const component of target.value.path) {
        let child: SelectionNode | undefined = node.children.get(component);
        if (!child) {
          budget.charge("retainedBytes", 128);
          child = { children: new Map(), targets: [] };
          node.children.set(component, child);
        }
        node = child;
      }
      budget.charge("retainedBytes", 8);
      node.targets.push(index);
    }
  }

  overlapping(paragraph: Location): Location[] {
    const { path, story } = paragraph.value;
    const matches: number[] = [];
    let node = this.#stories.get(story);
    for (const component of path) {
      this.budget.charge("work", 1);
      if (!node) break;
      for (const index of node.targets) {
        this.budget.charge("work", 1);
        this.budget.charge("retainedBytes", 8);
        matches.push(index);
      }
      node = node.children.get(component);
    }
    // Include descendants without scanning sibling branches. Iterative for deep XML.
    const pending = node ? [node] : [];
    this.budget.charge("retainedBytes", pending.length * 8);
    while (pending.length) {
      const current = pending.pop()!;
      this.budget.charge("work", current.targets.length + current.children.size + 1);
      this.budget.charge("retainedBytes", (current.targets.length + current.children.size) * 8);
      for (const index of current.targets) matches.push(index);
      for (const child of current.children.values()) pending.push(child);
    }
    this.budget.charge("work", matches.length * Math.ceil(Math.log2(matches.length + 1)));
    this.budget.charge("retainedBytes", matches.length * 8);
    return matches.sort((a, b) => a - b).map(index => this.selected[index]!);
  }
}
