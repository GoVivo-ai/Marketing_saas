/**
 * Dispatch messaging configuration: what each automation does and when.
 *
 * Stored as JSON on dispatch_messaging (settings, templates, features) and
 * always read through here, so a missing or malformed value falls back to a
 * default instead of breaking a tick. Defaults are generic — anything specific
 * to a client (its name, its support line, its tips) lives in that
 * workspace's templates, never in code.
 */

export const FEATURES = [
  "inbox",
  "reminders",
  "closeNudges",
  "tips",
  "autoReply",
  "missedCall",
  "alerts",
  "broadcasts",
] as const;
export type Feature = (typeof FEATURES)[number];

/** off: does nothing · shadow: logs what it would send · live: sends. */
export type FeatureMode = "off" | "shadow" | "live";
export const FEATURE_MODES: FeatureMode[] = ["off", "shadow", "live"];

export const FEATURE_INFO: Record<Feature, { label: string; description: string }> = {
  inbox: {
    label: "Inbox",
    description:
      "Reads the texts and missed calls that reach the line into the log, every minute. Auto-replies, missed-call texts and chat relays need it on.",
  },
  reminders: {
    label: "Pickup reminders",
    description:
      "Texts a driver whose run is still not accepted shortly before pickup — once per driver and pickup.",
  },
  closeNudges: {
    label: "Close-trip reminders",
    description:
      "Texts drivers flagged “Remind to close trips” after a run ends if it's still open. Stops at the afternoon cutoff.",
  },
  tips: {
    label: "Weekly tips",
    description: "One rotating tip a week to every active driver, paced inside the tip window.",
  },
  autoReply: {
    label: "Auto-replies",
    description:
      "Acknowledges an incoming text after a short wait — skipped if someone on the team already answered, during quiet hours, or for a plain “thanks”.",
  },
  missedCall: {
    label: "Missed-call texts",
    description: "Texts a caller the line missed, asking them to text instead. Morning only by default.",
  },
  alerts: {
    label: "Team chat alerts",
    description:
      "Posts at-risk runs, runs overdue to close and every incoming text to the dispatch team chat; texts the emergency phones on an emergency.",
  },
  broadcasts: {
    label: "Broadcasts",
    description: "Sends scheduled one-off messages to many drivers, paced.",
  },
};

export interface MessagingSettings {
  /** Default zone for drivers whose state isn't mapped. */
  timezone: string;
  /** Driver state (2 letters) → IANA zone, for multi-state rosters. */
  stateTimezones: Record<string, string>;
  reminderLeadMinutes: number;
  /** ± minutes around the target time a reminder may still fire. */
  reminderWindowMinutes: number;
  /** Portal statuses that mean "not accepted yet". */
  reminderStatuses: string[];
  closeNudgeMinutesAfter: number;
  /** No close-trip texts from this hour on (local). */
  closeNudgeCutoffHour: number;
  overdueAlertMinutes: number;
  autoReplyDelaySeconds: number;
  autoReplyCooldownMinutes: number;
  /** Weekdays (0 = Sunday) with quiet hours for auto-replies. */
  quietWeekdays: number[];
  quietStart: string;
  quietEnd: string;
  missedCallCutoffHour: number;
  missedCallCooldownMinutes: number;
  /** Non-urgent chat posts only inside these hours. */
  businessStartHour: number;
  businessEndHour: number;
  tipWeekday: number;
  tipStartHour: number;
  tipEndHour: number;
  /** yyyy-MM-dd dates with no tip (a broadcast replaces it that week). */
  tipSkipDates: string[];
  /** Paced sends (tips, broadcasts) per tick, and the gap between them. */
  sendBatch: number;
  sendPaceSeconds: number;
  /** RingCentral team chat id for alerts; empty = no chat posts. */
  dispatchChatId: string;
  /** E.164 numbers texted when a driver reports an emergency. */
  emergencyPhones: string[];
}

export const DEFAULT_SETTINGS: MessagingSettings = {
  timezone: "America/Los_Angeles",
  stateTimezones: {
    CA: "America/Los_Angeles",
    NV: "America/Los_Angeles",
    WA: "America/Los_Angeles",
    OR: "America/Los_Angeles",
    AZ: "America/Phoenix",
    CO: "America/Denver",
    TX: "America/Chicago",
    FL: "America/New_York",
  },
  reminderLeadMinutes: 90,
  reminderWindowMinutes: 5,
  reminderStatuses: ["Scheduled", "At Risk"],
  closeNudgeMinutesAfter: 30,
  closeNudgeCutoffHour: 13,
  overdueAlertMinutes: 30,
  autoReplyDelaySeconds: 90,
  autoReplyCooldownMinutes: 15,
  quietWeekdays: [1, 2, 3, 4, 5],
  quietStart: "05:00",
  quietEnd: "19:00",
  missedCallCutoffHour: 13,
  missedCallCooldownMinutes: 15,
  businessStartHour: 6,
  businessEndHour: 20,
  tipWeekday: 3,
  tipStartHour: 10,
  tipEndHour: 19,
  tipSkipDates: [],
  sendBatch: 15,
  sendPaceSeconds: 3,
  dispatchChatId: "",
  emergencyPhones: [],
};

/**
 * One message in every language we text drivers in. `{placeholders}` are
 * filled per driver. Portuguese is optional: an empty `pt` means Portuguese
 * speakers get what a driver with no language set gets (English + Spanish).
 */
export interface Bilingual {
  en: string;
  es: string;
  pt: string;
}

export const REPLY_INTENTS = ["checking_in", "running_late", "arrived", "issue", "unknown"] as const;
export type ReplyIntent = (typeof REPLY_INTENTS)[number];

export interface MessagingTemplates {
  reminder: Bilingual;
  closeNudge: Bilingual;
  missedCall: Bilingual;
  /** Auto-reply to a number that isn't on the roster (always sent in both). */
  unregistered: Bilingual;
  replies: Record<ReplyIntent, Bilingual>;
  /** Rotated by ISO week. */
  tips: Bilingual[];
}

export const DEFAULT_TEMPLATES: MessagingTemplates = {
  reminder: {
    en: "Hi {first_name}, this is {company}. You have a ride at {pickup_time} that hasn't been accepted yet. Do you need help with the app or with anything else to complete it? Thank you!",
    es: "Hola {first_name}, te escribe {company}. Tienes un viaje a las {pickup_time} que aun no has aceptado. Necesitas ayuda con la aplicacion o tienes algun inconveniente? Muchas gracias.",
    pt: "Ola {first_name}, aqui e a {company}. Voce tem uma viagem as {pickup_time} que ainda nao foi aceita. Precisa de ajuda com o aplicativo ou com mais alguma coisa para fazer a viagem? Obrigado!",
  },
  closeNudge: {
    en: "Hi {first_name}, this is {company}. Your trip ending around {end_time} should be closed out. If you already marked it Completed or No Show, thank you - please ignore this. If not, please close it in the app now. Thanks!",
    es: "Hola {first_name}, te escribe {company}. Tu viaje que terminaba alrededor de las {end_time} debe cerrarse. Si ya lo marcaste como Completado o No Show, gracias - ignora este mensaje. Si no, por favor cierralo en la app ahora. Gracias!",
    pt: "Ola {first_name}, aqui e a {company}. Sua viagem que terminava por volta das {end_time} precisa ser fechada. Se voce ja marcou como Completed ou No Show, obrigado - ignore esta mensagem. Se nao, por favor feche agora no aplicativo. Obrigado!",
  },
  missedCall: {
    en: "Hi {first_name}, we couldn't take your call - we're on another call with dispatch. Please text us here and we'll get back to you shortly.",
    es: "Hola {first_name}, no pudimos contestar tu llamada - estamos en otra llamada con dispatch. Por favor escribenos por aqui y te respondemos en breve.",
    pt: "Ola {first_name}, nao conseguimos atender sua ligacao - estamos em outra chamada com dispatch. Por favor mande uma mensagem por aqui e respondemos em breve.",
  },
  unregistered: {
    en: "Thank you, we got your message. We will get in contact with you shortly.",
    es: "Gracias, recibimos tu mensaje. Nos pondremos en contacto contigo en breve.",
    pt: "Obrigado, recebemos sua mensagem. Entraremos em contato com voce em breve.",
  },
  replies: {
    checking_in: {
      en: "Checked in at {time}. Have a safe shift, {first_name}!",
      es: "Registrado a las {time}. Buen turno, {first_name}!",
      pt: "Registrado as {time}. Bom turno, {first_name}!",
    },
    running_late: {
      en: "Got it - dispatch has been notified. Drive safe, {first_name}.",
      es: "Entendido - ya avisamos a dispatch. Conduce con cuidado, {first_name}.",
      pt: "Entendido - ja avisamos o dispatch. Dirija com cuidado, {first_name}.",
    },
    arrived: {
      en: "Arrival logged at {time}. Thanks {first_name}.",
      es: "Llegada registrada a las {time}. Gracias {first_name}.",
      pt: "Chegada registrada as {time}. Obrigado {first_name}.",
    },
    issue: {
      en: "Dispatch has been alerted. Someone will call you within 2 minutes. Stay safe.",
      es: "Dispatch ya fue notificado. Alguien te llamara en menos de 2 minutos. Mantente seguro.",
      pt: "O dispatch ja foi avisado. Alguem vai te ligar em menos de 2 minutos. Fique seguro.",
    },
    unknown: {
      en: "Thanks {first_name} - we got your message. Dispatch will follow up if needed.",
      es: "Gracias {first_name} - recibimos tu mensaje. Dispatch te contactara si es necesario.",
      pt: "Obrigado {first_name} - recebemos sua mensagem. O dispatch vai entrar em contato se for preciso.",
    },
  },
  tips: [],
};

// ─── Reading stored JSON ────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function sameType<T>(fallback: T, v: unknown): T {
  if (v === undefined || v === null) return fallback;
  if (Array.isArray(fallback)) return (Array.isArray(v) ? v : fallback) as T;
  if (typeof fallback === "number") return (typeof v === "number" && Number.isFinite(v) ? v : fallback) as T;
  if (isObj(fallback)) return (isObj(v) ? v : fallback) as T;
  return (typeof v === typeof fallback ? v : fallback) as T;
}

export function readSettings(raw: unknown): MessagingSettings {
  const src = isObj(raw) ? raw : {};
  const out = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof MessagingSettings)[]) {
    out[k] = sameType(DEFAULT_SETTINGS[k], src[k]);
  }
  return out as unknown as MessagingSettings;
}

function readBilingual(v: unknown, fallback: Bilingual): Bilingual {
  if (!isObj(v)) return fallback;
  return {
    en: typeof v.en === "string" ? v.en : fallback.en,
    es: typeof v.es === "string" ? v.es : fallback.es,
    // Templates saved before Portuguese existed pick up the default translation.
    pt: typeof v.pt === "string" ? v.pt : fallback.pt,
  };
}

export function readTemplates(raw: unknown): MessagingTemplates {
  const src = isObj(raw) ? raw : {};
  const replies = isObj(src.replies) ? src.replies : {};
  return {
    reminder: readBilingual(src.reminder, DEFAULT_TEMPLATES.reminder),
    closeNudge: readBilingual(src.closeNudge, DEFAULT_TEMPLATES.closeNudge),
    missedCall: readBilingual(src.missedCall, DEFAULT_TEMPLATES.missedCall),
    unregistered: readBilingual(src.unregistered, DEFAULT_TEMPLATES.unregistered),
    replies: Object.fromEntries(
      REPLY_INTENTS.map((k) => [k, readBilingual(replies[k], DEFAULT_TEMPLATES.replies[k])]),
    ) as Record<ReplyIntent, Bilingual>,
    tips: Array.isArray(src.tips)
      ? src.tips
          .map((t) => readBilingual(t, { en: "", es: "", pt: "" }))
          .filter((t) => t.en.trim() || t.es.trim() || t.pt.trim())
      : [],
  };
}

export function readFeatures(raw: unknown): Record<Feature, FeatureMode> {
  const src = isObj(raw) ? raw : {};
  return Object.fromEntries(
    FEATURES.map((f) => {
      const v = src[f];
      return [f, FEATURE_MODES.includes(v as FeatureMode) ? (v as FeatureMode) : "off"];
    }),
  ) as Record<Feature, FeatureMode>;
}

/** Which feature governs an outbound kind (manual sends always go out). */
export const KIND_FEATURE: Record<string, Feature | null> = {
  reminder: "reminders",
  close_nudge: "closeNudges",
  tip: "tips",
  broadcast: "broadcasts",
  auto_reply: "autoReply",
  missed_call_text: "missedCall",
  escalation: "alerts",
  alert: "alerts",
  relay: "alerts",
  manual: null,
  test: null,
};

export const KIND_LABEL: Record<string, string> = {
  reminder: "Pickup reminder",
  close_nudge: "Close-trip reminder",
  tip: "Weekly tip",
  broadcast: "Broadcast",
  auto_reply: "Auto-reply",
  missed_call_text: "Missed-call text",
  escalation: "Emergency escalation",
  manual: "Sent from Martech",
  human: "Sent from the line",
  alert: "Chat alert",
  relay: "Chat relay",
  inbound: "Incoming text",
  flow: "Custom flow",
  flow_alert: "Custom flow · chat",
  flow_note: "Custom flow · note",
  missed_call: "Missed call",
  test: "Test",
};
