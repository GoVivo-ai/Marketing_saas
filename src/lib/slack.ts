/**
 * Slack incoming webhooks — the simplest way to drop a message in a channel.
 * Create one in Slack (Apps → Incoming Webhooks → pick the channel) and put
 * its URL in the env var the caller reads. Best-effort: a Slack outage never
 * fails the request that produced the event.
 */
export async function postToSlack(
  webhookUrl: string | undefined,
  message: { text: string; blocks?: unknown[] },
): Promise<boolean> {
  if (!webhookUrl) return false;
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error(`[slack] webhook responded ${res.status}`);
    return res.ok;
  } catch (err) {
    console.error("[slack] webhook failed:", err);
    return false;
  }
}

/**
 * Vivo's own Slack bot (SLACK_BOT_TOKEN, scopes chat:write + users:read.email):
 * direct messages to a person, for alerts that belong to someone rather than
 * a channel. Best-effort like the webhook.
 */
export async function postSlackDm(userId: string, message: { text: string; blocks?: unknown[] }): Promise<boolean> {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token || !userId) return false;
  try {
    const res = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ channel: userId, ...message }),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!body.ok) console.error(`[slack] chat.postMessage failed: ${body.error ?? res.status}`);
    return !!body.ok;
  } catch (err) {
    console.error("[slack] chat.postMessage failed:", err);
    return false;
  }
}

export const slackBotConfigured = () => !!process.env.SLACK_BOT_TOKEN;

/** The Slack member with this email in Vivo's workspace, or why not. */
export async function findSlackUserByEmail(
  email: string,
): Promise<{ ok: true; id: string; name: string } | { ok: false; error: string }> {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) return { ok: false, error: "Vivo's Slack bot isn't set up on this server." };
  try {
    const res = await fetch(`https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(email)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      user?: { id: string; real_name?: string; name?: string };
    };
    if (!body.ok || !body.user) {
      return { ok: false, error: body.error === "users_not_found" ? "Nobody in Vivo's Slack has that email." : "Slack didn't answer; try again." };
    }
    return { ok: true, id: body.user.id, name: body.user.real_name || body.user.name || email };
  } catch {
    return { ok: false, error: "Slack didn't answer; try again." };
  }
}
