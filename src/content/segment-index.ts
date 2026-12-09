import { composedParent } from "./dom-roots";

/** Find live bindings from a mutation, including a subtree that has just been detached. */
export class SegmentIndex {
  private paths = new Map<string, { owner: Element; path: Node[] }>();
  private subtrees = new WeakMap<Node, Set<string>>();
  private owners = new WeakMap<Node, Set<string>>();

  add(id: string, owner: Element, path: Node[]): void {
    this.paths.set(id, { owner, path });
    for (const node of path) this.include(this.subtrees, node, id);
    this.include(this.owners, owner, id);
  }

  remove(id: string): void {
    const binding = this.paths.get(id);
    if (!binding) return;
    for (const node of binding.path) this.subtrees.get(node)?.delete(id);
    this.owners.get(binding.owner)?.delete(id);
    this.paths.delete(id);
  }

  retain(bindings: ReadonlyMap<string, unknown>): void {
    for (const id of this.paths.keys()) if (!bindings.has(id)) this.remove(id);
  }

  collectSubtree(node: Node, ids: Set<string>): void {
    for (const id of this.subtrees.get(node) ?? []) ids.add(id);
  }

  collectOwners(element: Element, ids: Set<string>): boolean {
    let found = false;
    for (let current: Element | null = element; current; current = composedParent(current)) {
      for (const id of this.owners.get(current) ?? []) { ids.add(id); found = true; }
    }
    return found;
  }

  private include(index: WeakMap<Node, Set<string>>, node: Node, id: string): void {
    let ids = index.get(node);
    if (!ids) index.set(node, ids = new Set());
    ids.add(id);
  }
}
