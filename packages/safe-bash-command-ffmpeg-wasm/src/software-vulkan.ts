/** A software upload/download pair shares pixels; it needs no host GPU or frame pool. */
export function softwareVulkanArgs(args: readonly string[]): readonly string[] {
  const init = args.indexOf('-init_hw_device'), select = args.indexOf('-filter_hw_device');
  if (init < 0 || select < 0 || init !== args.lastIndexOf('-init_hw_device') ||
      select !== args.lastIndexOf('-filter_hw_device')) return args;
  const name = args[select + 1];
  if (!name || name.trim() !== name || [...name].some(char => ':=,@'.includes(char)) ||
      args[init + 1] !== `vulkan=${name}:0,linear_images=1`) return args;

  const result = [...args];
  let transfers = 0;
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] !== '-vf' && args[i] !== '-filter:v') continue;
    const expression = args[++i]!;
    const filters: string[] = [];
    let start = 0, quoted = false;
    for (let offset = 0; offset < expression.length; offset++) {
      const char = expression[offset];
      if (char === '\\' && !quoted) offset++;
      else if (char === "'") quoted = !quoted;
      else if (char === ',' && !quoted) {
        filters.push(expression.slice(start, offset));
        start = offset + 1;
      }
    }
    if (quoted) return args;
    filters.push(expression.slice(start));
    for (let index = 0; index + 2 < filters.length; index++) {
      if (filters[index]!.trim() !== 'hwupload' || filters[index + 1]!.trim() !== 'hwdownload' ||
          filters[index + 2]!.trim() !== 'format=rgba') continue;
      // Retain format negotiation, timestamps and surrounding software filters.
      filters.splice(index, 2);
      transfers++;
    }
    result[i] = filters.join(',');
  }
  // Unsupported devices, mappings and transfer graphs retain upstream validation.
  return transfers ? result.filter((_, index) => index !== init && index !== init + 1 &&
    index !== select && index !== select + 1) : args;
}
