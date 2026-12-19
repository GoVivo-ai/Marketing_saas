import {
  pgTable,
  pgEnum,
  text,
  timestamp,
  integer,
  numeric,
  jsonb,
  date,
  boolean,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

// ─────────────────────────────────────────────────────────────────────────
// Enums
// ─────────────────────────────────────────────────────────────────────────

/** Global role of a user inside Vivo's organization. */
export const userRoleEnum = pgEnum("user_role", [
  "agency_admin", // Vivo team — full access to every workspace
  "agency_member", // Vivo team — access to assigned workspaces
  "client", // Client user — restricted to their own workspace(s)
  "developer", // Platform engineer — everything admins see + the /dev dashboard
  "operations", // Vivo dispatch team — the Dispatch module only
]);

/** Role of a user inside a specific workspace (client account). */
export const workspaceRoleEnum = pgEnum("workspace_role", [
  "admin", // full access to their company + team management
  "supervisor", // full access to their company's platform
  "agent", // Leads, Contact Queue and Pipeline only
]);

export const platformEnum = pgEnum("platform", [
  "meta", // Facebook + Instagram Ads (Phase 1)
  "google_ads", // Phase 2
  "tiktok", // Phase 3
  "linkedin", // Phase 3
  "manual", // Leads entered by hand (e.g. direct referrals from a client)
]);

export const connectionStatusEnum = pgEnum("connection_status", [
  "active",
  "expired",
  "error",
  "disconnected",
]);

export const leadStatusEnum = pgEnum("lead_status", [
  "new",
  "contacted",
  "qualified",
  "won",
  "lost",
]);

export const insightKindEnum = pgEnum("insight_kind", [
  "weekly_summary",
  "anomaly",
  "recommendation",
  "forecast",
]);

export const syncStatusEnum = pgEnum("sync_status", [
  "running",
  "success",
  "failed",
]);

// ─────────────────────────────────────────────────────────────────────────
// Platform settings (encrypted secrets managed from the UI)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Agency-level credentials (Meta system-user token, Anthropic API key…)
 * configured from Settings → Connections. Values are AES-256-GCM encrypted
 * with TOKEN_ENCRYPTION_KEY — the only secrets that stay in env are
 * infrastructure ones (DB, auth, encryption key, cron).
 */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  valueEnc: text("value_enc").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────
// Identity & tenancy
// ─────────────────────────────────────────────────────────────────────────

export const users = pgTable("users", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash"),
  role: userRoleEnum("role").notNull().default("client"),
  image: text("image"),
  // RingCentral per-user connection (AES-256-GCM encrypted tokens). Each user
  // self-connects their own RC account to call/SMS leads from the platform.
  rcAccessTokenEnc: text("rc_access_token_enc"),
  rcRefreshTokenEnc: text("rc_refresh_token_enc"),
  rcTokenExpiresAt: timestamp("rc_token_expires_at"),
  rcRefreshTokenExpiresAt: timestamp("rc_refresh_token_expires_at"),
  /** The user's own RingCentral number used as the "from" for RingOut/SMS. */
  rcFromNumber: text("rc_from_number"),
  rcOwnerId: text("rc_owner_id"),
  rcConnectedAt: timestamp("rc_connected_at"),
  // Dialpad per-user connection (same pattern as RingCentral). Calls/SMS are
  // keyed by the user's numeric Dialpad id, stored in dp_user_id.
  dpAccessTokenEnc: text("dp_access_token_enc"),
  dpRefreshTokenEnc: text("dp_refresh_token_enc"),
  dpTokenExpiresAt: timestamp("dp_token_expires_at"),
  dpRefreshTokenExpiresAt: timestamp("dp_refresh_token_expires_at"),
  /** The user's own Dialpad number, shown in Settings as the "from". */
  dpFromNumber: text("dp_from_number"),
  dpUserId: text("dp_user_id"),
  dpConnectedAt: timestamp("dp_connected_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * A workspace is one client of Vivo (e.g. Alexia, FTS, Vectora).
 * Every piece of marketing data is scoped to exactly one workspace —
 * this is the multi-tenancy boundary.
 */
export const workspaces = pgTable("workspaces", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  industry: text("industry"),
  logoUrl: text("logo_url"),
  /**
   * What a "conversion/result" is called for this client — the business
   * outcome leads convert into (e.g. "Sales", "Hires", "Appointments").
   * Generic so the Planner isn't hard-wired to one campaign type.
   */
  resultLabel: text("result_label").notNull().default("Sales"),
  /**
   * Free-text criteria the client uses to define a good lead (e.g. budget,
   * location, role). Fed to the AI lead-scoring engine so scores reflect
   * what actually matters for this client's business.
   */
  qualificationCriteria: text("qualification_criteria"),
  /** Short AI digest of qualificationCriteria for agent-facing surfaces. */
  qualificationCriteriaSummary: text("qualification_criteria_summary"),
  /** Brand color used to theme the client portal. */
  accentColor: text("accent_color"),
  /**
   * This client's own Meta system-user token (AES-256-GCM encrypted). Each
   * client has its own token; the Connections page lists and syncs that
   * client's ad accounts with it.
   */
  metaAccessTokenEnc: text("meta_access_token_enc"),
  /**
   * This client's Meta APP credentials (the app the client's token belongs
   * to), powering the real-time leadgen webhook: the webhook signature is
   * validated against each client's app secret, so onboarding a client never
   * touches server env vars. The id is informative; the secret is encrypted.
   */
  metaAppId: text("meta_app_id"),
  metaAppSecretEnc: text("meta_app_secret_enc"),
  /** This client's own Anthropic API key (encrypted) for AI scoring/insights. */
  anthropicApiKeyEnc: text("anthropic_api_key_enc"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: workspaceRoleEnum("role").notNull().default("agent"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("workspace_member_unique").on(t.workspaceId, t.userId)],
);

// ─────────────────────────────────────────────────────────────────────────
// Platform connections & campaign data
// ─────────────────────────────────────────────────────────────────────────

/** An authenticated link between a workspace and an ad platform account. */
export const connections = pgTable("connections", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  platform: platformEnum("platform").notNull(),
  /** External account id, e.g. Meta `act_xxxx`. */
  accountId: text("account_id").notNull(),
  accountName: text("account_name"),
  /** AES-256-GCM encrypted — never store raw tokens. */
  accessTokenEnc: text("access_token_enc"),
  refreshTokenEnc: text("refresh_token_enc"),
  tokenExpiresAt: timestamp("token_expires_at"),
  status: connectionStatusEnum("status").notNull().default("active"),
  lastSyncedAt: timestamp("last_synced_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const campaigns = pgTable(
  "campaigns",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    platform: platformEnum("platform").notNull(),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    /** Delivery as Ads Manager reports it — see the ad set columns above. */
    effectiveStatus: text("effective_status"),
    startTime: timestamp("start_time"),
    endTime: timestamp("end_time"),
    objective: text("objective"),
    dailyBudget: numeric("daily_budget", { precision: 12, scale: 2 }),
    /**
     * Per-campaign AI lead-scoring criteria (free-text prompt). When set, it
     * overrides the workspace-wide `qualificationCriteria` for leads belonging
     * to this campaign — so each campaign can be scored on its own terms.
     * Nullable = fall back to the workspace criteria. Preserved across re-syncs
     * (the platform upsert never writes this column).
     */
    scoringCriteria: text("scoring_criteria"),
    /**
     * Short AI-generated digest of scoringCriteria (a few bullets), shown to
     * agents in the Contact Queue instead of the full prompt. Regenerated
     * whenever the criteria is saved.
     */
    scoringCriteriaSummary: text("scoring_criteria_summary"),
    /**
     * The questions of the campaign's lead-gen form(s), refreshed from the
     * platform on every sync. Source of truth for the fields shown next to
     * the scoring-criteria editor — reflects the CURRENT form even before
     * any lead has answered it (lead formData only shows past submissions).
     */
    formQuestions: jsonb("form_questions").$type<
      { key: string; label?: string; type?: string }[]
    >(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("campaign_external_unique").on(t.connectionId, t.externalId),
    index("campaign_workspace_idx").on(t.workspaceId),
  ],
);

/** One row per campaign per day — the atom of all reporting. */
export const metricsDaily = pgTable(
  "metrics_daily",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
    impressions: integer("impressions").notNull().default(0),
    clicks: integer("clicks").notNull().default(0),
    leads: integer("leads").notNull().default(0),
    conversions: integer("conversions").notNull().default(0),
    /** Platform-reported extras (reach, frequency, video views…). */
    extra: jsonb("extra"),
  },
  (t) => [
    uniqueIndex("metrics_daily_unique").on(t.campaignId, t.date),
    index("metrics_workspace_date_idx").on(t.workspaceId, t.date),
  ],
);

/**
 * Ad sets live one level below campaigns. In geo-targeted accounts each ad set
 * targets a single city with a radius (its "audience location"), so we persist
 * that targeting geometry — city name, region/state, radius and the geocoded
 * lat/lng — to render each ad set as a circle on a map.
 */
export const adsets = pgTable(
  "adsets",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    platform: platformEnum("platform").notNull(),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    /**
     * Delivery, as Ads Manager reports it. `status` above is only the on/off
     * switch; these say whether it's actually spending — `effectiveStatus`
     * folds in inherited and review states, `learningStage` whether Meta is
     * still stabilising, and `endTime` whether the schedule already ran out.
     * See `deliveryStatus()` in lib/delivery.ts.
     */
    effectiveStatus: text("effective_status"),
    learningStage: text("learning_stage"),
    startTime: timestamp("start_time"),
    endTime: timestamp("end_time"),
    // Audience location (first targeted city) — null when the ad set isn't
    // city-targeted (e.g. region/country-level or custom locations).
    cityName: text("city_name"),
    cityRegion: text("city_region"),
    cityCountry: text("city_country"),
    radius: numeric("radius", { precision: 8, scale: 2 }),
    distanceUnit: text("distance_unit"), // "mile" | "kilometer"
    lat: numeric("lat", { precision: 9, scale: 6 }),
    lng: numeric("lng", { precision: 9, scale: 6 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("adset_external_unique").on(t.connectionId, t.externalId),
    index("adset_campaign_idx").on(t.campaignId),
    index("adset_workspace_idx").on(t.workspaceId),
  ],
);

/** One row per ad set per day — same grain as metricsDaily, one level deeper. */
export const adsetMetricsDaily = pgTable(
  "adset_metrics_daily",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    adsetId: text("adset_id")
      .notNull()
      .references(() => adsets.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
    impressions: integer("impressions").notNull().default(0),
    clicks: integer("clicks").notNull().default(0),
    leads: integer("leads").notNull().default(0),
    conversions: integer("conversions").notNull().default(0),
    extra: jsonb("extra"),
  },
  (t) => [
    uniqueIndex("adset_metrics_daily_unique").on(t.adsetId, t.date),
    index("adset_metrics_workspace_date_idx").on(t.workspaceId, t.date),
  ],
);

/**
 * Saved campaign plan — a workspace can keep any number of named plans. Each
 * plan is anchored to a month and captures the planned funnel (max budget →
 * target CPL → leads → conversion rate → sales) so it can be compared against
 * what was actually executed.
 */
export const monthlyPlans = pgTable(
  "monthly_plans",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** User-facing plan name, freely editable (e.g. "June push — Miami"). */
    name: text("name").notNull().default(""),
    /** First day of the planned month (e.g. 2026-06-01) — the plan's anchor. */
    month: date("month").notNull(),
    /**
     * Optional campaign window. When set, actuals & pacing use this range
     * instead of the whole calendar month (campaigns rarely line up with it).
     */
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    budget: numeric("budget", { precision: 14, scale: 2 }).notNull().default("0"),
    targetCpl: numeric("target_cpl", { precision: 12, scale: 2 }).notNull().default("0"),
    /** Lead → sale conversion rate, stored as a fraction (0.15 = 15%). */
    conversionRate: numeric("conversion_rate", { precision: 6, scale: 4 })
      .notNull()
      .default("0"),
    targetLeads: integer("target_leads").notNull().default(0),
    targetSales: integer("target_sales").notNull().default(0),
    notes: text("notes"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("monthly_plan_workspace_month_idx").on(t.workspaceId, t.month)],
);

/**
 * Per-city goal within a saved plan — one row per targeted city. The city is
 * keyed by name (ad sets churn month to month, cities persist). Leads and
 * budget per city are derived from this goal + the plan's CPL & conversion.
 */
export const planCityTargets = pgTable(
  "plan_city_targets",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    planId: text("plan_id")
      .notNull()
      .references(() => monthlyPlans.id, { onDelete: "cascade" }),
    month: date("month").notNull(),
    cityName: text("city_name").notNull(),
    /** Full state/region name from Meta's geo db (e.g. "Florida"). */
    region: text("region"),
    /** Target results (in the workspace's result unit) for this city. */
    targetResults: integer("target_results").notNull().default(0),
  },
  (t) => [uniqueIndex("plan_city_unique").on(t.planId, t.cityName)],
);

// ─────────────────────────────────────────────────────────────────────────
// Pipeline stages — customizable funnel columns, one ordered set per client
// ─────────────────────────────────────────────────────────────────────────

export const stages = pgTable(
  "stages",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Column accent color (hex). */
    color: text("color"),
    /** Funnel semantics so reporting/AI can tell outcomes apart. */
    kind: text("kind").notNull().default("open"), // open | won | lost
    /**
     * Whether leads in this stage still need outreach. Open stages that are
     * handled elsewhere (e.g. "In Contractor Compliance" — the lead is being
     * onboarded in an external system) opt out so their leads leave the
     * contact queue instead of resurfacing as follow-ups.
     */
    workable: boolean("workable").notNull().default(true),
    /**
     * A holding stage ("Future Follow-Up"): leads that aren't interested right
     * now but should be contacted later (car in the shop, only afternoons…).
     * They stay out of the contact queue until their call_back_at comes due,
     * then return as a due follow-up. Never climbed by the auto-advance.
     */
    parked: boolean("parked").notNull().default(false),
    /**
     * Set on the stage that collects leads nobody can reach ("Never Answer"):
     * after this many unanswered calls in a row a lead moves here by itself
     * and leaves the contact queue. Null = not a no-answer stage. Keep such a
     * stage `workable`: open + not workable means Contractor Compliance.
     */
    noAnswerAfter: integer("no_answer_after"),
    /** Only count calls from the last N hours. Null = no time limit. */
    noAnswerWindowHours: integer("no_answer_window_hours"),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("stage_workspace_position_idx").on(t.workspaceId, t.position)],
);

// ─────────────────────────────────────────────────────────────────────────
// Leads — the unified inbox that replaces duplicated spreadsheets
// ─────────────────────────────────────────────────────────────────────────

export const leads = pgTable(
  "leads",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id").references(() => campaigns.id, {
      onDelete: "set null",
    }),
    platform: platformEnum("platform").notNull(),
    /**
     * Acquisition channel ("meta_ads" | "website" | "manual" | …). Broader
     * than `platform`, which only names the ad network: a website form and a
     * hand-entered referral are both platform "manual" but different
     * channels. See lib/lead-source.ts.
     */
    source: text("source"),
    externalId: text("external_id"),
    name: text("name"),
    email: text("email"),
    phone: text("phone"),
    /** The ad set the lead came from — carries the audience-location radius. */
    adsetId: text("adset_id").references(() => adsets.id, {
      onDelete: "set null",
    }),
    /** City the lead reported in the form (raw), and its geocoded position. */
    geoCity: text("geo_city"),
    /**
     * The lead's own state ("Florida"): reported in the form, or derived from
     * the ZIP / geocoded city / phone area code (see lib/lead-region.ts).
     */
    geoRegion: text("geo_region"),
    geoLat: numeric("geo_lat", { precision: 9, scale: 6 }),
    geoLng: numeric("geo_lng", { precision: 9, scale: 6 }),
    /** Raw form answers exactly as the platform delivered them. */
    formData: jsonb("form_data"),
    status: leadStatusEnum("status").notNull().default("new"),
    /** Customizable pipeline stage (authoritative for the Kanban board). */
    stageId: text("stage_id").references(() => stages.id, {
      onDelete: "set null",
    }),
    /**
     * Contractor Compliance sub-pipeline: where the lead sits inside the CC
     * onboarding while its card stays in the "In Contractor Compliance"
     * column. `activated` → `next_steps_explained` (invited but never
     * activated the account — the team chases these every morning) →
     * `completing_a1s` (activated and completed at least one task — a valid
     * driver for the client) → `abandoned`. Null for leads never in CC.
     */
    ccStatus: text("cc_status"),
    /** 0–100, assigned by the AI lead-scoring engine (radius boost included). */
    aiScore: integer("ai_score"),
    /** Portion of aiScore earned for being inside the ad set's radius. */
    radiusBoost: integer("radius_boost").notNull().default(0),
    aiScoreReason: text("ai_score_reason"),
    /** Concrete next step for sales, generated alongside the score. */
    aiSuggestedAction: text("ai_suggested_action"),
    /**
     * RCA disqualification reason (the spreadsheet's RCA Lvl 1/2/3) — set when a
     * lead is marked lost/not-qualified. Three levels: driver → category →
     * specific reason, from the shared taxonomy in src/lib/rca.ts.
     */
    disqualL1: text("disqual_l1"),
    disqualL2: text("disqual_l2"),
    disqualL3: text("disqual_l3"),
    assignedToId: text("assigned_to_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /**
     * Soft "being worked right now" claim: set when an agent pulls the lead
     * up in the queue or opens its detail, honored for a short TTL so two
     * agents don't contact the same lead at once. Expires on its own — never
     * a hard lock.
     */
    workingById: text("working_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    workingAt: timestamp("working_at"),
    /**
     * When the score automation auto-contacted this lead (SMS). Doubles as the
     * idempotency guard: a lead is auto-contacted at most once, even across
     * re-scores.
     */
    autoContactedAt: timestamp("auto_contacted_at"),
    /**
     * "Call me back at …" — set from the queue's follow-up flow. The queue
     * parks the lead until then and surfaces it as a due callback after;
     * cleared by the next logged touch.
     */
    callBackAt: timestamp("call_back_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lead_external_unique").on(t.workspaceId, t.platform, t.externalId),
    index("lead_workspace_status_idx").on(t.workspaceId, t.status),
  ],
);

/**
 * Named, reusable AI scoring-criteria prompts. Saved from the campaign
 * scoring editor so the same criteria can be loaded into other campaigns,
 * tweaked and re-saved. Shows who created it and when.
 */
export const promptTemplates = pgTable(
  "prompt_templates",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    content: text("content").notNull(),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("prompt_template_name_unique").on(t.workspaceId, t.name)],
);

/**
 * Score-based auto-contact rule, one per workspace. When enabled, every lead
 * whose fresh AI score lands above/below the threshold is contacted
 * automatically: either an SMS is sent through the sender's connected
 * telephony account (RingCentral/Dialpad), or the lead is highlighted in the
 * Contact Queue with `message` as the agent's script.
 */
export const scoreAutomations = pgTable("score_automations", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  workspaceId: text("workspace_id")
    .notNull()
    .unique()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  /** Contact leads scoring "above" (>=) or "below" (<=) the threshold. */
  direction: text("direction").notNull().default("above"),
  threshold: integer("threshold").notNull().default(70),
  /** "sms" = send automatically; "queue" = flag in the Contact Queue. */
  action: text("action").notNull().default("sms"),
  /** SMS body or agent script. Supports {name} and {campaign} placeholders. */
  message: text("message").notNull().default(""),
  /** Whose telephony account sends the automated SMS. */
  senderUserId: text("sender_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Geocoding cache — maps a "City, Region, Country" query to coordinates so we
 * geocode each distinct place once (OpenStreetMap Nominatim is rate-limited).
 */
export const geocache = pgTable("geocache", {
  query: text("query").primaryKey(),
  lat: numeric("lat", { precision: 9, scale: 6 }).notNull(),
  lng: numeric("lng", { precision: 9, scale: 6 }).notNull(),
  /** Resolved place name (e.g. the city a ZIP code belongs to). */
  name: text("name"),
  /** State/region the place sits in ("California"), when the geocoder knows. */
  region: text("region"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** Append-only activity log per lead: notes, status changes, calls. */
export const leadEvents = pgTable(
  "lead_events",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    leadId: text("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    type: text("type").notNull(), // note | status_change | call | sms | whatsapp | email
    payload: jsonb("payload"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    // Per-lead lookups (latest event, latest stage entry, "worked by" agent).
    // Created by scripts/migrate-lead-events-index.ts.
    index("lead_events_lead_type_created_idx").on(t.leadId, t.type, t.createdAt),
  ],
);

// ─────────────────────────────────────────────────────────────────────────
// Contact priorities — the "slave" layer of lead scoring (ops meeting
// 2026-09-09). The campaign prompt (master) says what a good lead IS and
// never changes day to day; a priority says who to call FIRST this week —
// "Redondo leads", "already licensed", "California over Florida" — for the
// whole team or one agent. Applying one asks the AI how well each lead in
// its audience matches and stores a boost the Contact Queue adds on top of
// the score for ordering. Nothing here touches ai_score.
// ─────────────────────────────────────────────────────────────────────────

export const contactPriorities = pgTable(
  "contact_priorities",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** What to prioritize, in the supervisor's words. */
    prompt: text("prompt").notNull(),
    /** Audience: one campaign, or every campaign when null. */
    campaignId: text("campaign_id").references(() => campaigns.id, {
      onDelete: "cascade",
    }),
    /** Audience: leads whose ad set targets one of these states (null = any). */
    regions: jsonb("regions").$type<string[]>(),
    /**
     * Audience: leads in / advertised to one of these cities (null = any).
     * Keeps a city-specific priority inside the audience cap.
     */
    cities: jsonb("cities").$type<string[]>(),
    /** Audience: leads created in the last N days (null = any age). */
    sinceDays: integer("since_days"),
    /** Only this agent's queue is reordered (null = the whole team). */
    agentId: text("agent_id").references(() => users.id, { onDelete: "cascade" }),
    active: boolean("active").notNull().default(true),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Last time the boosts were computed, and over how many leads. */
    appliedAt: timestamp("applied_at"),
    appliedCount: integer("applied_count").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("contact_priority_workspace_idx").on(t.workspaceId)],
);

/** Per-lead result of applying a priority: how well it matches, as a boost. */
export const leadPriorities = pgTable(
  "lead_priorities",
  {
    priorityId: text("priority_id")
      .notNull()
      .references(() => contactPriorities.id, { onDelete: "cascade" }),
    leadId: text("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    /** 0–50 points added to the lead's score when ordering the queue. */
    boost: integer("boost").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lead_priority_unique").on(t.priorityId, t.leadId),
    index("lead_priority_lead_idx").on(t.leadId),
  ],
);

// ─────────────────────────────────────────────────────────────────────────
// AI insights & reporting
// ─────────────────────────────────────────────────────────────────────────

export const aiInsights = pgTable(
  "ai_insights",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: insightKindEnum("kind").notNull(),
    severity: text("severity").notNull().default("info"), // info | warning | critical
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** Structured evidence backing the insight (metrics, deltas, ids). */
    data: jsonb("data"),
    acknowledgedAt: timestamp("acknowledged_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("insight_workspace_idx").on(t.workspaceId, t.createdAt)],
);

export const reports = pgTable("reports", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  /** AI-written executive summary shown to the client. */
  summary: text("summary"),
  fileUrl: text("file_url"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const syncRuns = pgTable("sync_runs", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  connectionId: text("connection_id")
    .notNull()
    .references(() => connections.id, { onDelete: "cascade" }),
  status: syncStatusEnum("status").notNull().default("running"),
  startedAt: timestamp("started_at").notNull().defaultNow(),
  finishedAt: timestamp("finished_at"),
  /** Row counts per entity: { campaigns: 12, metrics: 340, leads: 28 } */
  stats: jsonb("stats"),
  error: text("error"),
});

/**
 * Provider call log mirrored from RingCentral, one row per call leg per user.
 * This is the source of truth for agent talk time: RingOut events in
 * lead_events only prove a call was placed — duration/result live here.
 * Calls are matched to leads by E.164 phone; unmatched rows keep leadId null
 * so off-platform calls still count toward the agent's activity.
 */
export const callLogs = pgTable(
  "call_logs",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("ringcentral"),
    /** The provider's own record id — dedupe key together with userId. */
    externalId: text("external_id").notNull(),
    direction: text("direction"), // Inbound | Outbound
    fromNumber: text("from_number"),
    toNumber: text("to_number"),
    startTime: timestamp("start_time").notNull(),
    durationSec: integer("duration_sec").notNull().default(0),
    /** Provider result, e.g. "Call connected", "Missed", "Voicemail". */
    result: text("result"),
    leadId: text("lead_id").references(() => leads.id, { onDelete: "set null" }),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("call_log_external_unique").on(t.userId, t.externalId),
    index("call_log_user_start_idx").on(t.userId, t.startTime),
    index("call_log_workspace_start_idx").on(t.workspaceId, t.startTime),
  ],
);

/**
 * The email account a user sends from inside the platform — their own Gmail
 * or Outlook, connected by OAuth, one per user. Leads see and reply to the
 * agent's real address; nothing is relayed through a shared sender. Tokens
 * are AES-256-GCM encrypted like the telephony ones on `users`.
 */
export const mailAccounts = pgTable("mail_accounts", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(), // gmail | outlook
  address: text("address").notNull(),
  displayName: text("display_name"),
  accessTokenEnc: text("access_token_enc").notNull(),
  refreshTokenEnc: text("refresh_token_enc").notNull(),
  tokenExpiresAt: timestamp("token_expires_at").notNull(),
  connectedAt: timestamp("connected_at").notNull().defaultNow(),
  /** Last send/refresh failure, surfaced in Settings so a dead link is visible. */
  lastError: text("last_error"),
});

/**
 * Reusable outreach messages per workspace — the SMS and email texts agents
 * pick from the Contact Queue and the lead page instead of retyping them.
 * Bodies carry placeholders ({first_name}, {city}, {agent_name}, …) and
 * optional city conditionals; see lib/message-templates.ts. One table for
 * both channels: `subject` is only meaningful for email.
 */
export const messageTemplates = pgTable(
  "message_templates",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** "sms" | "email" */
    channel: text("channel").notNull(),
    name: text("name").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    /** Display order in the picker (lower first). */
    sortOrder: integer("sort_order").notNull().default(0),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("message_template_name_unique").on(t.workspaceId, t.channel, t.name),
    index("message_template_workspace_idx").on(t.workspaceId, t.channel),
  ],
);

/**
 * RingCentral extension → platform user.
 *
 * The account-level call log names the caller only by extension id, so
 * without this table every synced call is an orphan. Auto-populated by
 * matching the extension's name/email against users, then correctable by
 * hand — a mismatch would silently credit an agent's calls to someone else,
 * which is worse than leaving them unassigned.
 */
export const rcExtensions = pgTable(
  "rc_extensions",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    /** RingCentral's own extension id (what the call log reports). */
    extensionId: text("extension_id").notNull(),
    extensionNumber: text("extension_number"),
    /** Name and email as RingCentral has them — shown when mapping by hand. */
    rcName: text("rc_name"),
    rcEmail: text("rc_email"),
    /** Null while unmatched: its calls sync but belong to nobody yet. */
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    /** "auto" when matched by name/email, "manual" once a human confirmed it. */
    matchedBy: text("matched_by").notNull().default("auto"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("rc_extension_unique").on(t.extensionId),
    index("rc_extension_user_idx").on(t.userId),
  ],
);

// ─────────────────────────────────────────────────────────────────────────
// Dispatch — one place for a driver, from hired lead to taking trips
// ─────────────────────────────────────────────────────────────────────────

/**
 * A driver on a client's roster (e.g. a transport client's EverDriven drivers). The
 * MDD is EverDriven's driver number and the key every other source uses
 * (trip CSV, covers, compliance). `leadId` links back to the lead Vivo
 * prospected, so a driver's story starts at the ad that found them.
 */
export const drivers = pgTable(
  "drivers",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    leadId: text("lead_id").references(() => leads.id, { onDelete: "set null" }),
    /**
     * How `leadId` was set: phone | email (matched automatically) · cc (the
     * driver was created when their lead entered Contractor Compliance) ·
     * manual (someone picked the lead) · import (the roster import) · none
     * (someone unlinked it — the matcher leaves the driver alone). Null for
     * drivers the matcher hasn't linked yet. See lib/dispatch/lead-link.ts.
     */
    leadLinkVia: text("lead_link_via"),
    leadLinkedAt: timestamp("lead_linked_at"),
    /** EverDriven driver number. Null while onboarding (not in the portal yet). */
    mdd: text("mdd"),
    name: text("name").notNull(),
    /** Uppercased, accent-free name — matches CSV rows that carry no MDD. */
    normName: text("norm_name").notNull(),
    /** E.164 when it parses; the raw text otherwise. */
    phone: text("phone"),
    phoneAlt: text("phone_alt"),
    email: text("email"),
    state: text("state"),
    area: text("area"),
    address: text("address"),
    /** onboarding | active | on_hold | inactive */
    status: text("status").notNull().default("active"),
    /** False for "Active — no routes": eligible but nothing assigned. */
    hasRoutes: boolean("has_routes").notNull().default(true),
    /** es | en | pt — the language every message to them goes out in. */
    language: text("language"),
    /** EverDriven/Contractor Compliance: eligible | not_eligible | not_on_portal (MDD not on the provider's list) | unknown */
    eligibility: text("eligibility").notNull().default("unknown"),
    eligibilityNote: text("eligibility_note"),
    eligibilityCheckedAt: timestamp("eligibility_checked_at"),
    /** The portal's own id for the driver ("Driver ID", not the MDD). Set by the portal sync. */
    portalDriverCode: text("portal_driver_code"),
    plate: text("plate"),
    photoUrl: text("photo_url"),
    /** District codes the portal lets them drive in. */
    eligibleDistricts: jsonb("eligible_districts").$type<string[]>(),
    vehicle: text("vehicle"),
    emergencyName: text("emergency_name"),
    emergencyPhone: text("emergency_phone"),
    emergencyRelation: text("emergency_relation"),
    /**
     * Safety equipment on hand: { camera, carSeats, boosters, buckleGuard,
     * hooks, vest, vestSize, sticker }. Loose on purpose — the list changes
     * with EverDriven's requirements.
     */
    equipment: jsonb("equipment").$type<DriverEquipment>().notNull().default({}),
    /** Gets the "close your trip" text after each run ends (chronic late closers). */
    closeNudge: boolean("close_nudge").notNull().default(false),
    /** Never texted by automations or broadcasts (replied STOP, or asked us to). */
    smsOptOut: boolean("sms_opt_out").notNull().default(false),
    notes: text("notes"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("driver_mdd_unique").on(t.workspaceId, t.mdd),
    index("driver_workspace_idx").on(t.workspaceId, t.status),
    index("driver_norm_name_idx").on(t.workspaceId, t.normName),
    index("driver_lead_idx").on(t.leadId),
  ],
);

export type DriverEquipment = {
  camera?: boolean;
  carSeats?: number;
  boosters?: number;
  buckleGuard?: number;
  hooks?: number;
  vest?: boolean;
  vestSize?: string;
  sticker?: boolean;
};

/**
 * The driver's timeline: everything the team learns about them, in one
 * feed — notes, calls, declined runs, incidents, status changes. Covers
 * have their own table (they carry structured fields) and are merged into
 * the feed on read.
 */
export const driverEvents = pgTable(
  "driver_events",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    driverId: text("driver_id")
      .notNull()
      .references(() => drivers.id, { onDelete: "cascade" }),
    /** note | call | declined | no_show | incident | status | compliance */
    kind: text("kind").notNull(),
    body: text("body"),
    /** When it happened (a declined run's trip date, an incident's day). */
    occurredAt: timestamp("occurred_at").notNull().defaultNow(),
    /** Null for system events (trip sync, imports). */
    authorId: text("author_id").references(() => users.id, { onDelete: "set null" }),
    /** Free-form context, e.g. { run, tripDate, source }. */
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("driver_event_driver_idx").on(t.driverId, t.occurredAt),
    index("driver_event_workspace_idx").on(t.workspaceId, t.kind, t.occurredAt),
  ],
);

/**
 * Absences and their covers — the "Ride Covers" spreadsheet. A driver calls
 * the line instead of declining; whoever takes the call logs it here, then
 * scheduling finds a rescue driver and swaps them in the portal.
 */
export const driverCovers = pgTable(
  "driver_covers",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Who took the driver's call (free text for imported history). */
    receivedBy: text("received_by"),
    receivedById: text("received_by_id").references(() => users.id, { onDelete: "set null" }),
    /** Day the driver called. */
    calledOn: date("called_on").notNull(),
    /** Day they can't drive. */
    affectedOn: date("affected_on").notNull(),
    company: text("company").notNull().default("EverDriven"),
    driverId: text("driver_id").references(() => drivers.id, { onDelete: "set null" }),
    driverName: text("driver_name").notNull(),
    area: text("area"),
    reason: text("reason"),
    /** Run(s) affected, as named in the portal. */
    runs: text("runs"),
    rescueDriverId: text("rescue_driver_id").references(() => drivers.id, {
      onDelete: "set null",
    }),
    rescueDriverName: text("rescue_driver_name"),
    rescueMdd: text("rescue_mdd"),
    /** Who made the swap in the EverDriven portal. */
    changedInPortalBy: text("changed_in_portal_by"),
    /** Negotiated pay for the rescue (USD) — hard zones pay more. */
    payment: numeric("payment", { precision: 10, scale: 2 }),
    comments: text("comments"),
    /** open (no rescue yet) | covered | uncovered */
    status: text("status").notNull().default("open"),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("driver_cover_workspace_idx").on(t.workspaceId, t.affectedOn),
    index("driver_cover_driver_idx").on(t.driverId),
    index("driver_cover_rescue_idx").on(t.rescueDriverId),
  ],
);

/**
 * EverDriven runs, from the portal's "all runs" CSV (posted every 10 minutes
 * by the Xpert worker to /upload-schedule). One row per run and day; a
 * re-upload updates the status in place and keeps when it last changed, so
 * "hasn't accepted for 40 minutes" is answerable.
 */
export const trips = pgTable(
  "trips",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    tripDate: date("trip_date").notNull(),
    /** "SR Name" in the CSV — the run's name, e.g. "NCA STAR ACADEMY 02 AM". */
    run: text("run").notNull(),
    start: text("start").notNull(),
    end: text("end"),
    driverId: text("driver_id").references(() => drivers.id, { onDelete: "set null" }),
    driverMdd: text("driver_mdd"),
    driverName: text("driver_name"),
    vehicle: text("vehicle"),
    stops: integer("stops"),
    passengers: integer("passengers"),
    miles: numeric("miles", { precision: 8, scale: 1 }),
    /** As the portal says it: Scheduled, At Risk, Accepted, ToStop, AtStop, Completed, NoShow, Canceled, Declined… */
    status: text("status").notNull(),
    statusChangedAt: timestamp("status_changed_at").notNull().defaultNow(),
    firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("trip_unique").on(t.workspaceId, t.tripDate, t.run, t.start),
    index("trip_date_idx").on(t.workspaceId, t.tripDate),
    index("trip_driver_idx").on(t.driverId, t.tripDate),
  ],
);

/** Every CSV the worker posted — the schedule's freshness and the worker's health. */
export const tripUploads = pgTable(
  "trip_uploads",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    rows: integer("rows").notNull(),
    upserted: integer("upserted").notNull(),
    statusChanges: integer("status_changes").notNull().default(0),
    unmatched: integer("unmatched").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("trip_upload_workspace_idx").on(t.workspaceId, t.createdAt)],
);

/**
 * A client's connection to a transport portal (today: EverDriven). The portal
 * has no API and blocks datacenter IPs, so a connector on a Vivo-controlled
 * machine does the fetching; it authenticates with this row's token (only the
 * SHA-256 is stored) and the token alone says which workspace it feeds.
 * Schedule and window live here so they're changed from Martech, not on the
 * machine. last_seen_at/agent_state are the connector's heartbeat.
 */
export const portalConnections = pgTable(
  "portal_connections",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("everdriven"),
    tokenHash: text("token_hash").notNull(),
    tokenPreview: text("token_preview").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    intervalMinutes: integer("interval_minutes").notNull().default(10),
    windowStartHour: integer("window_start_hour").notNull().default(5),
    windowEndHour: integer("window_end_hour").notNull().default(19),
    timezone: text("timezone").notNull().default("America/Los_Angeles"),
    lastSeenAt: timestamp("last_seen_at"),
    /** ok | login_required | portal_changed | error — as the connector reports it. */
    agentState: text("agent_state"),
    agentError: text("agent_error"),
    agentVersion: text("agent_version"),
    /** Slack incoming webhook that hears when the connector stops working and when it recovers. */
    alertSlackWebhookUrl: text("alert_slack_webhook_url"),
    /** Or a person, messaged directly by Vivo's Slack bot (SLACK_BOT_TOKEN); the label is who, for the page. */
    alertSlackUserId: text("alert_slack_user_id"),
    alertSlackLabel: text("alert_slack_label"),
    /** The last state announced there (login_required | portal_changed | offline | ok), so each change is told once. */
    alertedState: text("alerted_state"),
    /** Per dataset (drivers, routes, offers, runs): when it was asked for and last delivered. */
    datasets: jsonb("datasets").$type<Record<string, PortalDatasetState>>().notNull().default({}),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("portal_connection_unique").on(t.workspaceId, t.provider),
    uniqueIndex("portal_connection_token_unique").on(t.tokenHash),
  ],
);

/**
 * One fetch from the portal: requested by the schedule or by someone's
 * "Refresh" button, claimed by the connector, finished with the ingest result
 * or the reason it failed. The raw CSV is kept (30 days) only when it differs
 * from the previous one, for audit and re-processing.
 */
export const portalSyncs = pgTable(
  "portal_syncs",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    connectionId: text("connection_id")
      .notNull()
      .references(() => portalConnections.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** schedule | manual */
    trigger: text("trigger").notNull(),
    requestedById: text("requested_by_id").references(() => users.id, { onDelete: "set null" }),
    /** pending | running | done | failed */
    status: text("status").notNull().default("pending"),
    requestedAt: timestamp("requested_at").notNull().defaultNow(),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
    result: jsonb("result").$type<PortalSyncResult>(),
    error: text("error"),
    fileHash: text("file_hash"),
    rawCsv: text("raw_csv"),
  },
  (t) => [
    index("portal_sync_connection_idx").on(t.connectionId, t.requestedAt),
    index("portal_sync_status_idx").on(t.connectionId, t.status),
  ],
);

// ─────────────────────────────────────────────────────────────────────────
// Dispatch messaging — the texts to and from drivers, on the client's line
// ─────────────────────────────────────────────────────────────────────────

/**
 * How a workspace texts its drivers: which connected RingCentral user's line
 * sends, what each automation does (off / shadow / live), the timing knobs
 * and the message templates. Shadow mode writes what would have gone out to
 * the log without sending it, so a new automation can run next to whatever it
 * replaces before it takes over. Settings and templates are JSON on purpose:
 * they are read through lib/dispatch/messaging/config.ts, which fills defaults.
 */
export const dispatchMessaging = pgTable("dispatch_messaging", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  workspaceId: text("workspace_id")
    .notNull()
    .unique()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  /** Whose RingCentral connection (and number) the automations use. */
  senderUserId: text("sender_user_id").references(() => users.id, { onDelete: "set null" }),
  features: jsonb("features").$type<Record<string, string>>().notNull().default({}),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  templates: jsonb("templates").$type<Record<string, unknown>>().notNull().default({}),
  /** Where reading the line's texts and calls picks up on the next tick. */
  inboundCursor: timestamp("inbound_cursor"),
  callCursor: timestamp("call_cursor"),
  /** Lease so two overlapping ticks never work the same workspace. */
  tickLockedUntil: timestamp("tick_locked_until"),
  lastTickAt: timestamp("last_tick_at"),
  lastTickError: text("last_tick_error"),
  lastTickSummary: jsonb("last_tick_summary").$type<Record<string, number>>(),
  updatedById: text("updated_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * A custom automation built in Dispatch → Automations → Custom flows: one
 * trigger, conditions, actions (see lib/dispatch/messaging/flows.ts). Runs in
 * the messaging engine next to the built-in automations, with its own
 * off/shadow/live switch.
 */
export const dispatchFlows = pgTable(
  "dispatch_flows",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** off | shadow | live */
    mode: text("mode").notNull().default("off"),
    trigger: jsonb("trigger").$type<Record<string, unknown>>().notNull(),
    conditions: jsonb("conditions").$type<Record<string, unknown>>().notNull().default({}),
    actions: jsonb("actions").$type<Record<string, unknown>[]>().notNull().default([]),
    cooldownMinutes: integer("cooldown_minutes").notNull().default(60),
    lastFiredAt: timestamp("last_fired_at"),
    fireCount: integer("fire_count").notNull().default(0),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    updatedById: text("updated_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("dispatch_flow_ws_idx").on(t.workspaceId, t.mode)],
);

/**
 * Every message on the dispatch line, both ways, and every post to the team
 * chat: the log, and the outbox (rows wait as "scheduled" until a tick sends
 * them). `dedup_key` makes each automation fire once — a reminder per driver
 * and pickup, a weekly tip per driver and week — however often ticks run.
 */
export const dispatchMessages = pgTable(
  "dispatch_messages",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** out | in */
    direction: text("direction").notNull(),
    /** sms | mms | chat | call | note (a custom flow's note on the driver) */
    channel: text("channel").notNull().default("sms"),
    /**
     * reminder | close_nudge | tip | broadcast | auto_reply | missed_call_text |
     * escalation | manual | human (sent by a person from the line, outside
     * Martech) | alert | relay (inbound copied to the team chat) | inbound |
     * missed_call | test | flow, flow_alert, flow_note (custom flows; meta.flowId)
     */
    kind: text("kind").notNull(),
    /** scheduled | sending | sent | failed | skipped | shadow | received */
    status: text("status").notNull(),
    driverId: text("driver_id").references(() => drivers.id, { onDelete: "set null" }),
    /** The other party, E.164. Null for team-chat posts. */
    phone: text("phone"),
    /** Our number on the message. */
    linePhone: text("line_phone"),
    body: text("body"),
    language: text("language"),
    /** Inbound only: checking_in | running_late | arrived | issue | courtesy | stop | unknown */
    intent: text("intent"),
    dedupKey: text("dedup_key"),
    broadcastId: text("broadcast_id"),
    sendAfter: timestamp("send_after"),
    /** Not sent by then → skipped (a reminder an hour late is noise). */
    expiresAt: timestamp("expires_at"),
    sentAt: timestamp("sent_at"),
    error: text("error"),
    rcMessageId: text("rc_message_id"),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("dispatch_message_dedup").on(t.workspaceId, t.dedupKey),
    index("dispatch_message_created_idx").on(t.workspaceId, t.createdAt),
    index("dispatch_message_outbox_idx").on(t.workspaceId, t.status, t.sendAfter),
    index("dispatch_message_driver_idx").on(t.driverId, t.createdAt),
    index("dispatch_message_phone_idx").on(t.workspaceId, t.phone, t.createdAt),
    index("dispatch_message_rc_idx").on(t.workspaceId, t.rcMessageId),
    index("dispatch_message_broadcast_idx").on(t.broadcastId, t.status),
  ],
);

/**
 * A one-off message to many drivers (a policy change, a safety reminder, a
 * school closure). Starting it writes one outbox row per driver and part; the
 * ticks then send them paced, and anything still unsent at `end_at` is dropped.
 */
export const dispatchBroadcasts = pgTable(
  "dispatch_broadcasts",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    bodyEn: text("body_en"),
    bodyEs: text("body_es"),
    /** Optional; Portuguese speakers get English + Spanish when it's empty. */
    bodyPt: text("body_pt"),
    audience: jsonb("audience").$type<BroadcastAudience>().notNull(),
    /** One image or PDF sent as MMS with each text (base64, ≤ 1 MB). */
    attachmentName: text("attachment_name"),
    attachmentType: text("attachment_type"),
    attachmentData: text("attachment_data"),
    startAt: timestamp("start_at").notNull(),
    endAt: timestamp("end_at"),
    /** draft | scheduled | sending | done | canceled */
    status: text("status").notNull().default("scheduled"),
    recipients: integer("recipients"),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("dispatch_broadcast_workspace_idx").on(t.workspaceId, t.startAt)],
);

export type BroadcastAudience = {
  /** all | language | areas | drivers */
  type: "all" | "language" | "areas" | "drivers";
  language?: "en" | "es" | "pt";
  areas?: string[];
  driverIds?: string[];
};

export type PortalDatasetState = {
  requestedAt?: string;
  deliveredAt?: string;
  count?: number;
  error?: string | null;
};

/** Every driver the portal lists for the provider, linked to the roster by MDD. */
export const portalDrivers = pgTable(
  "portal_drivers",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** The portal's GUID for the driver. */
    portalId: text("portal_id").notNull(),
    code: text("code"),
    mdd: text("mdd"),
    firstName: text("first_name"),
    lastName: text("last_name"),
    eligible: boolean("eligible").notNull().default(false),
    districts: jsonb("districts").$type<string[]>().notNull().default([]),
    vehicle: jsonb("vehicle").$type<{ make?: string | null; model?: string | null; color?: string | null; plate?: string | null }>(),
    photoUrl: text("photo_url"),
    deleted: boolean("deleted").notNull().default(false),
    driverId: text("driver_id").references(() => drivers.id, { onDelete: "set null" }),
    firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("portal_driver_unique").on(t.workspaceId, t.portalId),
    index("portal_driver_mdd_idx").on(t.workspaceId, t.mdd),
    index("portal_driver_code_idx").on(t.workspaceId, t.code),
  ],
);

export type PortalRouteSchedule = {
  day: string | null;
  tripType: string | null;
  miles: number | null;
  pay: number | null;
  stops: number | null;
  students: number | null;
  firstPickup: { time: string | null; name: string | null; city: string | null } | null;
  lastDropoff: { time: string | null; name: string | null; city: string | null } | null;
};

/** Standing routes: the portal's accepted subscription runs, and offers still open to the provider. */
export const portalRoutes = pgTable(
  "portal_routes",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** The portal's subscription-run id. */
    portalKey: text("portal_key").notNull(),
    /** accepted | open | gone (no longer listed) */
    status: text("status").notNull(),
    routeName: text("route_name"),
    startDate: date("start_date"),
    endDate: date("end_date"),
    districts: jsonb("districts").$type<string[]>().notNull().default([]),
    tripTypes: jsonb("trip_types").$type<string[]>().notNull().default([]),
    /** AM, PM or both. */
    pickupAmPm: jsonb("pickup_am_pm").$type<string[]>().notNull().default([]),
    tripDays: jsonb("trip_days").$type<string[]>().notNull().default([]),
    driverCode: text("driver_code"),
    driverName: text("driver_name"),
    driverId: text("driver_id").references(() => drivers.id, { onDelete: "set null" }),
    substitutes: jsonb("substitutes").$type<{ code: string | null; name: string | null }[]>().notNull().default([]),
    schedules: jsonb("schedules").$type<PortalRouteSchedule[]>().notNull().default([]),
    requirements: jsonb("requirements").$type<string[]>().notNull().default([]),
    equipment: jsonb("equipment").$type<{ name: string; count: number }[]>().notNull().default([]),
    offeredAt: timestamp("offered_at"),
    firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("portal_route_unique").on(t.workspaceId, t.portalKey),
    index("portal_route_status_idx").on(t.workspaceId, t.status),
    index("portal_route_driver_idx").on(t.driverId),
  ],
);

export type PortalRunStop = {
  order: number;
  time: string | null;
  /** pickup | dropoff | both */
  kind: string;
  /** Facility name (a school); empty for a home. */
  name: string | null;
  /** Street address — a school's only; a home's is never stored. */
  address?: string | null;
  city: string | null;
  state: string | null;
  zip?: string | null;
  /** Trip numbers picked up / dropped off here. */
  pickups?: number[];
  dropoffs?: number[];
};
export type PortalRunTrip = {
  number: number | null;
  state: string | null;
  serviceLevel: string | null;
  monitor: boolean;
  requirements: string[];
  equipment: string[];
};

/** A day's run as the portal details it: stops in order with times, and each rider's trip state. */
export const portalRuns = pgTable(
  "portal_runs",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    runDate: date("run_date").notNull(),
    vehicleRunId: integer("vehicle_run_id").notNull(),
    routeName: text("route_name").notNull(),
    runState: text("run_state"),
    miles: numeric("miles", { precision: 8, scale: 1 }),
    passengers: integer("passengers"),
    districts: jsonb("districts").$type<string[]>().notNull().default([]),
    driverCode: text("driver_code"),
    driverName: text("driver_name"),
    driverId: text("driver_id").references(() => drivers.id, { onDelete: "set null" }),
    substitute: boolean("substitute").notNull().default(false),
    plate: text("plate"),
    stops: jsonb("stops").$type<PortalRunStop[]>().notNull().default([]),
    riders: jsonb("riders").$type<PortalRunTrip[]>().notNull().default([]),
    requirements: jsonb("requirements").$type<string[]>().notNull().default([]),
    equipment: jsonb("equipment").$type<{ name: string; count: number }[]>().notNull().default([]),
    firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("portal_run_unique").on(t.workspaceId, t.runDate, t.vehicleRunId),
    index("portal_run_route_idx").on(t.workspaceId, t.runDate, t.routeName),
    index("portal_run_driver_idx").on(t.driverId, t.runDate),
  ],
);

/**
 * A run a person asked to see in full (riders' names, home addresses). The
 * connector reads that one run from the portal and drops the answer here; the
 * page shows it once and the answer is wiped (result → null). The row stays
 * as a record of who looked at which run, and when.
 */
export type PortalLookupView = {
  stops: { order: number; address: string; pickUp: string[]; dropOff: string[] }[];
  passengers: string[];
};
export const portalLookups = pgTable(
  "portal_lookups",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    vehicleRunId: integer("vehicle_run_id").notNull(),
    requestedBy: text("requested_by").references(() => users.id, { onDelete: "set null" }),
    /** pending → working → done | error; expired when nobody read it in time. */
    status: text("status").notNull().default("pending"),
    result: jsonb("result").$type<PortalLookupView | null>(),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    pickedAt: timestamp("picked_at"),
    doneAt: timestamp("done_at"),
    readAt: timestamp("read_at"),
  },
  (t) => [index("portal_lookup_ws_idx").on(t.workspaceId, t.status, t.createdAt)],
);

export type PortalSyncResult = {
  parsed: number;
  inserted: number;
  statusChanges: number;
  declined: number;
  removed: number;
  newDrivers: number;
  unmatched: number;
  unchanged?: boolean;
};

/**
 * One inbound lead webhook per workspace. The token is the whole credential:
 * it lives in the URL an admin copies out of Settings → Connections and
 * pastes into whatever tool posts leads (a website form, a hiring portal,
 * Zapier). Regenerating mints a new token and silently retires the old URL.
 */
export const inboundWebhooks = pgTable("inbound_webhooks", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  workspaceId: text("workspace_id")
    .notNull()
    .unique()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  /** Slack incoming-webhook URL; every new lead is announced there. */
  slackWebhookUrl: text("slack_webhook_url"),
  receivedCount: integer("received_count").notNull().default(0),
  lastReceivedAt: timestamp("last_received_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────
// API keys — personal bearer tokens for the read-only MCP server
// ─────────────────────────────────────────────────────────────────────────

/**
 * A personal API key lets an MCP client (Claude Code, Claude Desktop, Cursor)
 * query the platform as this user: same role, same workspaces, read-only.
 * Only the SHA-256 hash is stored; the plaintext is shown once at creation.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Human label chosen by the user, e.g. "Claude Code laptop". */
    name: text("name").notNull(),
    /** SHA-256 hex of the full token — looked up on every request. */
    keyHash: text("key_hash").notNull().unique(),
    /** First characters of the token so the user can tell keys apart. */
    keyPrefix: text("key_prefix").notNull(),
    lastUsedAt: timestamp("last_used_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("api_key_user_idx").on(t.userId)],
);

// ─────────────────────────────────────────────────────────────────────────
// OAuth 2.1 authorization server — lets MCP clients (claude.ai, ChatGPT,
// Claude Code) get a read-only token through a normal sign-in + consent flow
// instead of a pasted API key.
// ─────────────────────────────────────────────────────────────────────────

/** A client registered via Dynamic Client Registration (RFC 7591). */
export const oauthClients = pgTable("oauth_clients", {
  /** The public client_id (random, opaque). */
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** SHA-256 of the client_secret; null for public (PKCE-only) clients. */
  secretHash: text("secret_hash"),
  /** Exact-match allowlist of redirect URIs. */
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  /** none | client_secret_post | client_secret_basic */
  tokenEndpointAuthMethod: text("token_endpoint_auth_method").notNull().default("none"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** Short-lived authorization code issued after the user approves consent. */
export const oauthCodes = pgTable("oauth_codes", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  codeHash: text("code_hash").notNull().unique(),
  clientId: text("client_id")
    .notNull()
    .references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  /** PKCE S256 challenge — mandatory, public clients have no other proof. */
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope").notNull().default("read"),
  /** RFC 8707 resource indicator the client asked for, if any. */
  resource: text("resource"),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** An access + refresh token pair; refreshing rotates both in place. */
export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessHash: text("access_hash").notNull().unique(),
    refreshHash: text("refresh_hash").notNull().unique(),
    scope: text("scope").notNull().default("read"),
    accessExpiresAt: timestamp("access_expires_at").notNull(),
    refreshExpiresAt: timestamp("refresh_expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
    lastUsedAt: timestamp("last_used_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("oauth_token_user_idx").on(t.userId)],
);

// ─────────────────────────────────────────────────────────────────────────
// Relations
// ─────────────────────────────────────────────────────────────────────────

export const usersRelations = relations(users, ({ many }) => ({
  memberships: many(workspaceMembers),
}));

export const workspacesRelations = relations(workspaces, ({ many }) => ({
  members: many(workspaceMembers),
  connections: many(connections),
  campaigns: many(campaigns),
  leads: many(leads),
  insights: many(aiInsights),
}));

export const workspaceMembersRelations = relations(workspaceMembers, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [workspaceMembers.workspaceId],
    references: [workspaces.id],
  }),
  user: one(users, {
    fields: [workspaceMembers.userId],
    references: [users.id],
  }),
}));

export const campaignsRelations = relations(campaigns, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [campaigns.workspaceId],
    references: [workspaces.id],
  }),
  connection: one(connections, {
    fields: [campaigns.connectionId],
    references: [connections.id],
  }),
  metrics: many(metricsDaily),
}));

export const leadsRelations = relations(leads, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [leads.workspaceId],
    references: [workspaces.id],
  }),
  campaign: one(campaigns, {
    fields: [leads.campaignId],
    references: [campaigns.id],
  }),
  events: many(leadEvents),
}));

/**
 * Clickwrap proof for the Platform Terms (legal v1, B11): who accepted which
 * version, when and from where. One row per acceptance; a new terms version
 * means a new row. No foreign key on purpose — the record must outlive the
 * user it belongs to.
 */
export const termsAcceptances = pgTable(
  "terms_acceptances",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id").notNull(),
    email: text("email").notNull(),
    version: text("version").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    acceptedAt: timestamp("accepted_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("terms_acceptances_user_version_idx").on(t.userId, t.version)],
);
