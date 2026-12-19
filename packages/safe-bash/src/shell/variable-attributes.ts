function needsAttributeValidation(attributes: string | undefined): boolean {
  return Boolean(attributes && attributes !== "i" && attributes !== "l" && attributes !== "u");
}

export class VariableAttributes extends Map<string, string> {
  activeCount = 0;
  validationCount = 0;

  constructor(entries?: Iterable<readonly [string, string]>) {
    super();
    if (entries) for (const [name, attributes] of entries) this.set(name, attributes);
  }

  override set(name: string, attributes: string): this {
    const previous = this.get(name);
    super.set(name, attributes);
    if (previous) this.activeCount--;
    if (needsAttributeValidation(previous)) this.validationCount--;
    if (attributes) this.activeCount++;
    if (needsAttributeValidation(attributes)) this.validationCount++;
    return this;
  }

  override delete(name: string): boolean {
    const previous = this.get(name);
    const deleted = super.delete(name);
    if (previous) this.activeCount--;
    if (needsAttributeValidation(previous)) this.validationCount--;
    return deleted;
  }

  override clear(): void {
    super.clear();
    this.activeCount = 0;
    this.validationCount = 0;
  }
}
