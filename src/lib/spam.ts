/**
 * Bot-submission filter shared by every way a lead enters the platform: Meta
 * sync, the AlexYah hiring portal, the public /join form and the inbound lead
 * webhook. Leads typed in by the team are trusted and never pass through it.
 *
 * Since Dec 2026 bots fill open forms with links in the name fields
 * ("Sofia_night visited you: https://share.google/…"). A real person never
 * puts a URL in their name or address, so a link there is enough to reject.
 */
const SPAM_PATTERN =
  /(https?:\/\/|www\.|visited you|share\.google|t\.me\/|bit\.ly|\.(com|net|org|ru|xyz|top|site|online|link|click)\/)/i;

export interface SpamCheckFields {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  city?: string | null;
  state?: string | null;
}

export function looksLikeSpam(fields: SpamCheckFields): boolean {
  return [fields.firstName, fields.lastName, fields.name, fields.city, fields.state].some(
    (v) => typeof v === "string" && SPAM_PATTERN.test(v),
  );
}
