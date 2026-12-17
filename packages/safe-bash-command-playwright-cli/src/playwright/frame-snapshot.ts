import type { PlaywrightElementHandle, SnapshotContentNode, SnapshotNode } from './adapter.js';

export interface FrameSnapshotInput {
  /** Optional UTF-8 snapshot output budget; omission means unlimited. */
  readonly maxSnapshotBytes?: number;
  readonly maxSnapshotRefs: number;
  readonly root?: SnapshotNode | PlaywrightElementHandle;
  readonly depth?: number;
  readonly boxes?: boolean;
}

export type FrameSnapshotStatus = 'ok' | 'ref-limit' | 'invalid-input' | 'failed';
export type FrameSnapshotRenderStatus = FrameSnapshotStatus | 'invalid-refs' | 'byte-limit';

export interface FrameSnapshotRenderResult {
  readonly status: FrameSnapshotRenderStatus;
  readonly text: string;
}

export interface FrameSnapshotCapsule {
  readonly nodes: readonly SnapshotNode[];
  readonly status: FrameSnapshotStatus;
  readonly count: number;
  readonly identities: readonly number[];
  render(refs: readonly string[]): FrameSnapshotRenderResult;
}

export function createFrameSnapshot(input: FrameSnapshotInput): FrameSnapshotCapsule {
  type SnapshotDocument = {
    readonly body: Partial<SnapshotNode> | null;
    readonly defaultView?: unknown;
    querySelectorAll(selector: string): ArrayLike<SnapshotNode>;
  };
  const maxSnapshotRefs = input?.maxSnapshotRefs;
  const maxSnapshotBytes = input?.maxSnapshotBytes ?? Infinity;
  const nodes: SnapshotNode[] = [];
  const depths = new Map<SnapshotContentNode, number>();
  const root = input.root as SnapshotNode | undefined;
  let document: SnapshotDocument;
  const capsule = {
    status: 'ok' as FrameSnapshotStatus,
    count: 0,
    nodes,
    get identities() {
      const key = Symbol.for('@poe-platform/safe-bash/snapshot-nodes');
      const host = globalThis as unknown as Record<symbol, { nodes: WeakMap<object, number>; sequence: number }>;
      const state = host[key] ??= { nodes: new WeakMap(), sequence: 0 };
      return nodes.map(node => {
        let id = state.nodes.get(node);
        if (id === undefined) { id = ++state.sequence; state.nodes.set(node, id); }
        return id;
      });
    },
    render(refs: readonly string[]): FrameSnapshotRenderResult {
      if (capsule.status !== 'ok') return { status: capsule.status, text: '' };
      try {
        if (!Array.isArray(refs) || refs.length !== nodes.length || refs.some(ref => typeof ref !== 'string')) return { status: 'invalid-refs', text: '' };
        let text = '';
        const output = {
          append(value: string) {
            text += value;
          },
        };
        const scope = root ?? document.body;
        let content = input.depth ? '' : scope?.innerText || '';
        if (input.depth && scope) {
          // Read text only from admitted levels; aggregate innerText would leak
          // the descendants omitted by --depth.
          content = '';
          const stack: { node: SnapshotContentNode; depth: number }[] = [];
          if (scope.firstChild) stack.push({ node: scope.firstChild, depth: depths.get(scope as SnapshotNode) ?? -1 });
          while (stack.length) {
            const { node, depth } = stack.pop()!;
            if (node.nextSibling) stack.push({ node: node.nextSibling, depth });
            const currentDepth = depths.get(node) ?? depth;
            if (currentDepth > input.depth) continue;
            if (node.tagName) {
              const style = node.ownerDocument?.defaultView?.getComputedStyle?.(node);
              if (['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(node.tagName.toUpperCase())
                || node.getAttribute?.('aria-hidden') === 'true' || node.getAttribute?.('hidden') != null
                || style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse') continue;
              if (node.firstChild) stack.push({ node: node.firstChild, depth: currentDepth });
            } else if (node.nodeType === 3) content += (node.textContent || '') + '\n';
          }
        }
        let start = 0;
        while (start < content.length) {
          const newline = content.indexOf('\n', start);
          const end = newline === -1 ? content.length : newline;
          const paragraph = content.slice(start, end).trim();
          if (paragraph) {
            output.append('- text ');
            output.append(JSON.stringify(paragraph));
            output.append('\n');
          }
          start = end + 1;
        }
        const roles: Record<string, string> = { button: 'button', input: 'textbox', textarea: 'textbox', select: 'combobox', a: 'link' };
        const inputRoles: Record<string, string> = { checkbox: 'checkbox', radio: 'radio', number: 'spinbutton', range: 'slider', search: 'searchbox', button: 'button', submit: 'button', reset: 'button', image: 'button' };
        const contentRoles = new Set(['button', 'cell', 'checkbox', 'columnheader', 'gridcell', 'heading', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'row', 'rowheader', 'switch', 'tab', 'tooltip', 'treeitem']);
        const prohibitedRoles = new Set(['caption', 'code', 'deletion', 'emphasis', 'generic', 'insertion', 'mark', 'none', 'paragraph', 'presentation', 'strong', 'subscript', 'superscript', 'suggestion', 'term', 'time']);
        const naming = {
          attribute(node: SnapshotContentNode, name: string) { return (node.getAttribute?.(name) || ''); },
          normalize(value: string) {
            let result = '';
            let space = false;
            for (const character of value) {
              if (' \t\n\r\f'.includes(character)) space = result.length > 0;
              else {
                result += (space ? ' ' : '') + character;
                space = false;
              }
            }
            return result;
          },
          hidden(node: SnapshotContentNode) {
            const style = node.ownerDocument?.defaultView?.getComputedStyle?.(node);
            const hiddenAttribute = node.getAttribute?.('hidden');
            return naming.attribute(node, 'aria-hidden') === 'true' || (hiddenAttribute !== null && hiddenAttribute !== undefined)
              || style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse' || style?.contentVisibility === 'hidden';
          },
          hiddenReference(node: SnapshotContentNode) {
            for (let current: SnapshotContentNode | null | undefined = node; current; current = current.parentElement) {
              if (current.tagName && naming.hidden(current)) return true;
            }
            return false;
          },
          contentName(root: SnapshotContentNode, reference: boolean, control?: SnapshotNode) {
            const includeHidden = reference && naming.hiddenReference(root);
            const stack: ({ node: SnapshotContentNode; sibling: boolean } | null)[] = [{ node: root, sibling: false }];
            let result = '';
            const content = { append(value: string) {
              result += value;
            } };
            while (stack.length) {
              const entry = stack.pop();
              if (!entry) { content.append(' '); continue; }
              const { node: current, sibling } = entry;
              if (sibling && current.nextSibling) stack.push({ node: current.nextSibling, sibling: true });
              if (current === control) continue;
              if (!current.tagName) {
                if (current.nodeType === undefined || current.nodeType === 3) content.append(current.textContent || '');
                continue;
              }
              const tag = current.tagName.toLowerCase();
              if (['script', 'style', 'template', 'noscript'].includes(tag) || !includeHidden && naming.hidden(current)) continue;
              if (current !== root || reference) {
                const role = naming.attribute(current, 'role');
                const explicit = prohibitedRoles.has(role) ? '' : naming.normalize(naming.attribute(current, 'aria-label'));
                const replacement = explicit || (tag === 'img' || tag === 'input' && naming.attribute(current, 'type') === 'image' ? naming.attribute(current, 'alt') : '');
                if (replacement) {
                  content.append(` ${replacement} `);
                  continue;
                }
              }
              const display = current.ownerDocument?.defaultView?.getComputedStyle?.(current).display;
              if (tag === 'br' || display && display !== 'inline' && display !== 'contents') {
                content.append(' ');
                stack.push(null);
              }
              if (current.firstChild) stack.push({ node: current.firstChild, sibling: true });
            }
            return naming.normalize(result);
          },
          accessibleName(node: SnapshotNode, tag: string, type: string, role: string) {
            if (prohibitedRoles.has(role)) return '';
            const ids = naming.attribute(node, 'aria-labelledby');
            const seen = new Set<string>();
            let validReference = false;
            let labelledBy = '';
            let labelId = '';
            for (const character of ids + ' ') {
              if (' \t\n\r\f'.includes(character)) {
                if (labelId && !seen.has(labelId)) {
                  seen.add(labelId);
                  const label = node.ownerDocument?.getElementById?.(labelId);
                  if (label) {
                    validReference = true;
                    const name = naming.contentName(label, true);
                    labelledBy = labelledBy + (labelledBy && name ? ' ' : '') + name;
                  }
                }
                labelId = '';
              } else labelId += character;
            }
            if (validReference) return labelledBy;
            const explicit = naming.normalize(naming.attribute(node, 'aria-label'));
            if (explicit) return explicit;
            const labels = node.labels;
            if (labels?.length) {
              let name = '';
              for (let index = 0; index < labels.length; index++) {
                const label = naming.contentName(labels[index]!, true, node);
                name = name + (name && label ? ' ' : '') + label;
              }
              return name;
            }
            if (tag === 'input' && ['button', 'submit', 'reset'].includes(type)) return (node.value || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : ''));
            if (tag === 'input' && type === 'image' && naming.attribute(node, 'alt')) return naming.attribute(node, 'alt');
            const contents = contentRoles.has(role) && !['input', 'textarea', 'select'].includes(tag) ? naming.contentName(node, false) : '';
            return contents || naming.attribute(node, 'title') || (tag === 'input' || tag === 'textarea' ? naming.attribute(node, 'placeholder') : '');
          },
        };
        for (let index = 0; index < nodes.length; index++) {
          const node = nodes[index]!;
          const tag = node.tagName.toLowerCase();
          const type = (naming.attribute(node, 'type') || 'text').toLowerCase();
          const role = naming.attribute(node, 'role') || (tag === 'input' ? (Object.hasOwn(inputRoles, type) ? inputRoles[type]! : 'textbox')
            : tag === 'select' && (node.multiple || (node.size ?? 0) > 1) ? 'listbox' : Object.hasOwn(roles, tag) ? roles[tag]! : tag);
          const name = naming.accessibleName(node, tag, type, role);
          output.append('  '.repeat(depths.get(node) ?? 0) + '- ');
          output.append(JSON.stringify(role).slice(1, -1));
          output.append(' ');
          output.append(JSON.stringify(name.trim()));
          output.append(' [ref=');
          output.append(refs[index]!);
          output.append(']');
          if (input.boxes) {
            if (!node.getBoundingClientRect) return { status: 'failed', text: '' };
            const box = node.getBoundingClientRect();
            const values = [box.x, box.y, box.width, box.height];
            if (values.some(value => !Number.isFinite(value))) return { status: 'failed', text: '' };
            output.append(` [box=${values.map(Math.round).join(',')}]`);
          }
          const checked = node.getAttribute('aria-checked');
          if (['checkbox', 'radio', 'switch'].includes(role)) {
            output.append(` [checked=${checked && ['true', 'false', 'mixed'].includes(checked) ? checked : node.indeterminate ? 'mixed' : String(node.checked === true)}]`);
          }
          if (node.disabled || node.getAttribute('aria-disabled') === 'true') output.append(' [disabled]');
          if (type !== 'password' && ['textbox', 'searchbox', 'spinbutton', 'slider', 'combobox', 'listbox'].includes(role)) {
            const value = node.value;
            if (value !== undefined) {
              output.append(' [value=');
              output.append(JSON.stringify(value));
              output.append(']');
            }
          }
          if (index + 1 < nodes.length && depths.get(nodes[index + 1]!)! > depths.get(node)!) output.append(':');
          output.append('\n');
        }
        if (maxSnapshotBytes !== Infinity && new TextEncoder().encode(text).byteLength > maxSnapshotBytes) return { status: 'byte-limit', text: '' };
        return { status: 'ok', text };
      } catch {
        return { status: 'failed', text: '' };
      }
    },
  };
  try {
    if ((maxSnapshotBytes !== Infinity && !Number.isSafeInteger(maxSnapshotBytes)) || maxSnapshotBytes < 0 || (maxSnapshotRefs !== Infinity && !Number.isSafeInteger(maxSnapshotRefs)) || maxSnapshotRefs < 0) {
      capsule.status = 'invalid-input';
      return capsule;
    }
    document = (globalThis as typeof globalThis & { document: SnapshotDocument }).document;
    if (input.depth !== undefined && (!Number.isSafeInteger(input.depth) || input.depth < 0)) {
      capsule.status = 'invalid-input';
      return capsule;
    }
    if (root && (!root.isConnected || root.ownerDocument && root.ownerDocument !== document)) {
      capsule.status = 'failed';
      return capsule;
    }
    const selector = 'button, input, textarea, select, a[href], [role], [contenteditable="true"]';
    const candidates = root ? root.querySelectorAll!(selector) : document.querySelectorAll(selector);
    if (!input.depth && candidates.length + (root ? 1 : 0) > maxSnapshotRefs) {
      capsule.status = 'ref-limit';
      return capsule;
    }
    if (root) {
      if (maxSnapshotRefs < 1) { capsule.status = 'ref-limit'; return capsule; }
      depths.set(root, 0);
      nodes.push(root);
    }
    for (let index = 0; index < candidates.length; index++) {
      const node = candidates[index]!;
      let depth = 0;
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const parentDepth = depths.get(parent);
        if (parentDepth !== undefined) { depth = parentDepth + 1; break; }
      }
      depths.set(node, depth);
      if (!input.depth || depth <= input.depth) nodes.push(node);
      if (nodes.length > maxSnapshotRefs) {
        nodes.length = 0;
        capsule.status = 'ref-limit';
        return capsule;
      }
    }
    capsule.count = nodes.length;
  } catch {
    nodes.length = 0;
    capsule.status = 'failed';
  }
  return capsule;
}
