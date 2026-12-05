import { cryptPassword as rustCryptPassword } from "safe-bash-checksum-engine/crypt";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

const encoder = new TextEncoder();

/** The modular crypt formats used by OpenSSL passwd (not a raw password digest). */
export async function cryptPassword(password: string, saltInput: string, mode: string, signal: AbortSignal, maxIterations: number): Promise<string> {
  let rounds = mode === "1" || mode === "apr1" ? 1000 : 5000;
  let roundPrefix = "";
  if ((mode === "5" || mode === "6") && saltInput.startsWith("rounds=")) {
    const separator = saltInput.indexOf("$");
    const value = saltInput.slice(7, separator);
    if (separator < 0 || !value || Array.from(value).some(c => !"0123456789".includes(c))) throw new PublicDiagnostic("invalid crypt rounds");
    rounds = Math.max(1000, Number(value));
    roundPrefix = `rounds=${rounds}$`;
    saltInput = saltInput.slice(separator + 1);
  }
  if (!Number.isSafeInteger(rounds) || rounds > maxIterations) throw new PublicDiagnostic("password hash exceeds maximum iterations");
  const salt = saltInput.split("$")[0]!.slice(0, mode === "1" || mode === "apr1" ? 8 : 16);
  const encoded = await rustCryptPassword(mode, encoder.encode(password), encoder.encode(salt), rounds, signal);
  return `$${mode}$${roundPrefix}${salt}$${encoded}`;
}
