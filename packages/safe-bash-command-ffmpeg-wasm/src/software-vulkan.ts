/** A software upload/download pair shares pixels; it needs no host GPU or frame pool. */
export function softwareVulkanArgs(args: readonly string[]): { args: readonly string[]; warning?: string } {
  const devices = new Set<string>(), removed = new Set<number>();
  let selected: string | undefined, last = '', logLevel = 32;
  let acceleration: number | undefined, decoder: number | undefined;
  let format: string | undefined, selector: string | undefined, inputs = 0;
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (option === '-v' || option === '-loglevel') {
      const level = args[++i]?.split('+').at(-1) ?? '';
      const named = ['quiet', 'panic', 'fatal', 'error', 'warning', 'info', 'verbose', 'debug', 'trace'].indexOf(level);
      if (named >= 0) logLevel = (named - 1) * 8;
      else if (level && Number.isFinite(Number(level))) logLevel = Number(level);
    } else if (option === '-hwaccel') {
      acceleration = i++;
    } else if (option === '-hwaccel_device') {
      selector = args[++i];
    } else if (option === '-f') {
      format = args[++i];
    } else if (option === '-i') {
      inputs++;
      if (acceleration !== undefined && args[acceleration + 1] === 'vulkan') {
        if (format !== 'rawvideo' || (selector !== undefined && selector !== '0')) return { args };
        decoder = acceleration;
      }
      acceleration = undefined;
      selector = format = undefined;
      i++;
    } else if (option === '-init_hw_device') {
      const value = args[i + 1] ?? '', colon = value.indexOf(':');
      const name = value.slice('vulkan='.length, colon);
      if (!value.startsWith('vulkan=') || !name || name.trim() !== name ||
          [...name].some(char => ':=,@'.includes(char)) || devices.has(name) ||
          ![':0,linear_images=0', ':0,linear_images=1'].includes(value.slice(colon))) return { args };
      devices.add(name);
      last = name;
      removed.add(i).add(++i);
    } else if (option === '-filter_hw_device') {
      if (selected !== undefined || !devices.has(args[i + 1] ?? '')) return { args };
      selected = args[i + 1];
      removed.add(i).add(++i);
    }
  }
  // A simple graph has an unambiguous decoder context with one input. Leave
  // multi-input selection and unsupported decoders to upstream validation.
  if (decoder !== undefined && inputs !== 1) return { args };
  if (!devices.size && decoder === undefined) return { args };

  const result = [...args];
  if (decoder !== undefined) result[decoder + 1] = 'none';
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
    if (quoted) return { args };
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
  if (!transfers) return { args };
  return {
    args: result.filter((_, index) => !removed.has(index)),
    ...(selected === undefined && devices.size > 1 && logLevel >= 24 ? {
      warning: `There are ${devices.size} hardware devices. device ${last} of type vulkan is picked for filters by default. Set hardware device explicitly with the filter_hw_device option if device ${last} is not usable for filters.\n`
    } : {})
  };
}
