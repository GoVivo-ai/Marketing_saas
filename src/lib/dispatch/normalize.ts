/** Shared helpers for matching drivers across the portal CSV, imports and forms. */

/** Uppercase, accent- and whitespace-normalized — how names are compared. */
export function normalizeName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

/** US numbers to E.164 (+1XXXXXXXXXX); anything else comes back trimmed, or null when empty. */
export function normalizePhone(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return s;
}

/** EverDriven driver number as text, without stray whitespace or ".0". */
export function normalizeMdd(raw: unknown): string | null {
  const s = String(raw ?? "").replace(/\s+/g, "").replace(/\.0+$/, "");
  return /^\d+$/.test(s) ? s : null;
}

/** "es" / "en" / "pt" from whatever a sheet says ("Spanish", "Español", "EN", "Português"…). */
export function normalizeLanguage(raw: unknown): "es" | "en" | "pt" | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith("pt") || s.startsWith("por")) return "pt";
  if (s.startsWith("sp") || s.startsWith("es")) return "es";
  if (s.startsWith("en") || s.startsWith("in")) return "en";
  return null;
}

/** "+18059479229" → "(805) 947-9229"; anything that isn't a US number is shown as stored. */
export function displayPhone(raw: string | null | undefined): string {
  const d = (raw ?? "").replace(/\D/g, "");
  const ten = d.length === 11 && d.startsWith("1") ? d.slice(1) : d.length === 10 ? d : null;
  return ten ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : (raw ?? "").trim();
}

/** "MAURICIO QUIJADA RECINOS" → "Mauricio Quijada Recinos"; mixed-case names are left alone. */
export function tidyName(raw: string): string {
  const s = raw.replace(/\s+/g, " ").trim();
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
}
