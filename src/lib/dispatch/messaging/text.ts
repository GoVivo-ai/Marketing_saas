import type { Bilingual } from "./config";

/** RingCentral refuses SMS text over this length. */
export const MAX_SMS_CHARS = 1000;
const BOTH_SEPARATOR = "\n\n---\n\n";

export type Lang = "en" | "es" | null;

/** Fills `{name}` placeholders; unknown ones are left as typed. */
export function fill(template: string, vars: Record<string, string>): string {
  return template
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m))
    .replace(/[ \t]+([,.!?])/g, "$1"); // "Hi {first_name}," with no name → "Hi,"
}

/**
 * The texts one driver gets for a bilingual message: theirs, or both when we
 * don't know their language. Both go as one text while it fits, else as two.
 */
export function bilingualParts(msg: Bilingual, lang: Lang, vars: Record<string, string>): string[] {
  const en = fill(msg.en, vars).trim();
  const es = fill(msg.es, vars).trim();
  if (lang === "en") return en ? [en] : es ? [es] : [];
  if (lang === "es") return es ? [es] : en ? [en] : [];
  if (!en || !es) return [en || es].filter(Boolean);
  const both = en + BOTH_SEPARATOR + es;
  return both.length <= MAX_SMS_CHARS ? [both] : [en, es];
}

export const firstName = (name: string | null | undefined) =>
  (name ?? "").trim().split(/\s+/)[0] || "driver";

// ─── SMS encoding ───────────────────────────────────────────────────────

const GSM7 =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà^{}\\[~]|€";
const GSM7_SET = new Set(GSM7);

/**
 * How the carrier will see a text. One accent outside GSM-7 (á, í, ó, ú, ¡)
 * turns the whole message into Unicode with 70-char segments, and some
 * carriers reject long Unicode texts outright — the reason past Spanish
 * blasts were rewritten without accents.
 */
export function smsInfo(text: string) {
  const unicode = [...text].some((c) => !GSM7_SET.has(c));
  const length = [...text].length;
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  const segments = length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi);
  const offenders = unicode ? [...new Set([...text].filter((c) => !GSM7_SET.has(c)))] : [];
  return { unicode, length, segments, offenders, tooLong: length > MAX_SMS_CHARS };
}

// ─── Reading what drivers text us ───────────────────────────────────────

export type Intent = "checking_in" | "running_late" | "arrived" | "issue" | "courtesy" | "stop" | "unknown";

/** Checked in order: an emergency wins over "thanks", "ya llegué, gracias" is an arrival. */
const KEYWORDS: [Intent, string[]][] = [
  [
    "issue",
    [
      "accident", "crash", "emergency", "broke down", "broken down", "flat tire", "stranded",
      "injured", "hurt", "911", "urgent", "problem with bus", "problem with van", "police",
      "need help", "call me", "send help",
      "accidente", "choque", "emergencia", "se descompuso", "descompuesto", "llanta ponchada",
      "varado", "herido", "lastimado", "urgente", "policia", "necesito ayuda", "llamame",
    ],
  ],
  [
    "running_late",
    [
      "running late", "gonna be late", "going to be late", "be late", "i'll be late", "ill be late",
      "delayed", "behind schedule", "stuck in traffic", "traffic jam", "bad traffic",
      "voy tarde", "llego tarde", "retraso", "retrasado", "demora", "atrasado", "trafico",
    ],
  ],
  [
    "arrived",
    [
      "arrived", "i'm here", "im here", "at pickup", "at the school", "at school", "on site",
      "at site", "at location", "at stop", "made it", "got here",
      "llegue", "ya llegue", "estoy aqui", "en el lugar", "en la escuela", "en parada",
    ],
  ],
  [
    "checking_in",
    [
      "checking in", "check in", "checkin", "check-in", "starting shift", "start shift", "on duty",
      "starting my shift", "clocked in", "clock in", "on the road", "starting route",
      "starting my route", "on my way", "omw",
      "registrandome", "iniciando turno", "empezando turno", "comenzando ruta", "iniciando ruta",
      "en turno", "ya empece", "listo para empezar", "empezando", "en camino", "voy en camino",
    ],
  ],
  [
    "courtesy",
    [
      "thank you", "thanks", "thank u", "you're welcome", "youre welcome", "you are welcome",
      "no problem", "appreciate it", "appreciated", "sounds good", "have a good day",
      "have a great day", "have a good one", "good night", "goodnight", "see you", "talk soon",
      "goodbye", "ok thanks", "gracias", "de nada", "igualmente", "buen dia", "buenas noches",
      "que tengas", "nos vemos", "hasta luego", "adios", "te lo agradezco",
    ],
  ],
];

export function normalizeText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Phrase match on word boundaries, so "hurt" doesn't fire inside "Hurtado". */
function contains(text: string, phrase: string): boolean {
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`).test(text);
}

export function parseIntent(message: string): Intent {
  const norm = normalizeText(message);
  if (!norm) return "unknown";
  // STOP only as the whole message — "can't stop at the school" isn't an opt-out.
  if (/^(stop|stopall|unsubscribe|cancel|end|quit)[.!]*$/.test(norm)) return "stop";
  for (const [intent, phrases] of KEYWORDS) {
    if (phrases.some((p) => contains(norm, p))) return intent;
  }
  return "unknown";
}

const SPANISH_MARKERS = new Set([
  "ya", "estoy", "voy", "llegue", "tarde", "ruta", "turno", "gracias", "ayuda", "esta", "este",
  "necesito", "trafico", "retraso", "retrasado", "atrasado", "hola", "buenos", "buenas", "si",
  "no puedo", "mañana", "hoy", "viaje",
]);

export function detectLanguage(message: string): "en" | "es" {
  if (/[áéíóúñ¿¡]/i.test(message)) return "es";
  const words = new Set(normalizeText(message).split(" "));
  for (const w of words) if (SPANISH_MARKERS.has(w)) return "es";
  return "en";
}
