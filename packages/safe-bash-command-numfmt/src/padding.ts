import { decodeFoldUnit, portableWidth } from "safe-bash-command-fold";
import { quote, textBytes } from "./presentation.js";

export function displayWidth(rendered: string, utf8: boolean): number {
  if (!utf8 || !/[\x80-\xff]/.test(rendered)) return rendered.length;
  const bytes = textBytes(rendered);
  let width = 0;
  for (let offset = 0; offset < bytes.length;) {
    const unit = decodeFoldUnit(bytes, offset, bytes.length - offset, true)!;
    width += unit.valid ? Math.max(0, portableWidth(unit.cp)) : 1;
    offset += unit.length;
  }
  return width;
}

export async function emitPadded(settings: { padding: bigint; left: boolean; unicode: boolean; utf8: boolean }, output: { emit(text: string, error?: boolean): void | Promise<void> }, rendered: string, error = false): Promise<void> {
  const padding = Math.max(0, Number(settings.padding) - displayWidth(rendered, settings.utf8));
  const spaces = async (): Promise<void> => {
    for (let remaining = padding; remaining > 0; remaining -= 1024) {
      await output.emit(" ".repeat(Math.min(remaining, 1024)), error);
    }
  };
  if (!settings.left) await spaces();
  await output.emit(error ? quote(rendered, settings.unicode).slice(settings.unicode ? 3 : 1, settings.unicode ? -3 : -1) : rendered, error);
  if (settings.left) await spaces();
}

