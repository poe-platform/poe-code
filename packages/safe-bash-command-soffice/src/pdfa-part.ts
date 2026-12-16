export function pdfaPart(filterOptions?: string): 1 | 2 | 3 | undefined {
  try {
    const option = JSON.parse(filterOptions ?? "{}").SelectPdfVersion;
    const value = option && typeof option === "object" ? option.value : option;
    if (value === 1 || value === "1") return 1;
    if (value === 2 || value === "2") return 2;
    if (value === 3 || value === "3") return 3;
  } catch { /* Ignore invalid FilterData, matching ordinary PDF export. */ }
}

