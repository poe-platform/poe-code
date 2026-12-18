export class VariableAttributes extends Map<string, string> {
  activeCount = 0;

  constructor(entries?: Iterable<readonly [string, string]>) {
    super();
    if (entries) for (const [name, attributes] of entries) this.set(name, attributes);
  }

  override set(name: string, attributes: string): this {
    const previous = this.get(name);
    super.set(name, attributes);
    if (previous) this.activeCount--;
    if (attributes) this.activeCount++;
    return this;
  }

  override delete(name: string): boolean {
    const previous = this.get(name);
    const deleted = super.delete(name);
    if (previous) this.activeCount--;
    return deleted;
  }

  override clear(): void {
    super.clear();
    this.activeCount = 0;
  }
}
