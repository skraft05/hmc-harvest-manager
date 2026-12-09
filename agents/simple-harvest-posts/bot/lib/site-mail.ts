/**
 * Emails a saved weekly draft by posting it over HTTPS to the Simple Harvest
 * site's /api/report endpoint (site/server.mjs -> site/mail.mjs).
 * Read REPORT_ADDRESS_TOKEN inside the call; hosted secrets arrive per request
 * after modules load. Never print or return the token.
 */
export const REPORT_URL = "https://simple-harvest.apps.grok.bot/api/report";
export const REPORT_CLIENT_HEADER = "X-Simple-Harvest-Client";
export const REPORT_CLIENT_NAME = "hmc-desktop";
export const REPORT_TOKEN_HEADER = "X-Simple-Harvest-Token";

const REPORT_TOKEN_MIN = 32;
const REPORT_SUBJECT_MAX = 100;
const REPORT_TEXT_MAX = 40000;
const REPORT_BODY_MAX_BYTES = 64000;
const REPORT_TIMEOUT_MS = 15000;

export type DraftMailResult = {
  sent: boolean;
  reason?: string;
};

type TokenCheck =
  | { ok: true; token: string }
  | { ok: false; reason: string };

export function mailToken(env: NodeJS.ProcessEnv = process.env): TokenCheck {
  const raw = env.REPORT_ADDRESS_TOKEN;
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, reason: "REPORT_ADDRESS_TOKEN is not set" };
  }
  const token = raw.trim();
  if (token.length < REPORT_TOKEN_MIN || /[\r\n\0]/.test(token)) {
    return { ok: false, reason: "REPORT_ADDRESS_TOKEN is not valid" };
  }
  return { ok: true, token };
}

export async function sendDraftMail(
  draft: { weekKey: string; topic: string; body: string },
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<DraftMailResult> {
  const checked = mailToken(env);
  if (!checked.ok) return { sent: false, reason: checked.reason };
  if (typeof fetchImpl !== "function") {
    return { sent: false, reason: "mail failed" };
  }

  const payload = buildPayload(draft);
  if (!payload.ok) return { sent: false, reason: payload.reason };

  try {
    const res = await fetchImpl(REPORT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        [REPORT_CLIENT_HEADER]: REPORT_CLIENT_NAME,
        [REPORT_TOKEN_HEADER]: checked.token,
      },
      body: payload.body,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    });

    if (res.status === 200) {
      let data: unknown = null;
      try {
        data = JSON.parse(await res.text());
      } catch {
        data = null;
      }
      if (
        data &&
        typeof data === "object" &&
        "ok" in data &&
        (data as { ok?: unknown }).ok === true
      ) {
        return { sent: true };
      }
      return { sent: false, reason: "mail relay returned an unexpected response" };
    }

    return { sent: false, reason: statusReason(res.status) };
  } catch (error) {
    return { sent: false, reason: safeMailError(error) };
  }
}

function buildPayload(draft: {
  weekKey: string;
  topic: string;
  body: string;
}): { ok: true; body: string } | { ok: false; reason: string } {
  const weekKey = oneLine(draft.weekKey) || "this week";
  const topic = oneLine(draft.topic) || "Weekly draft";
  const subject = `Simple Harvest Facebook draft ${weekKey}`.slice(
    0,
    REPORT_SUBJECT_MAX,
  );
  const content = String(draft.body || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
  const text = [
    `Week: ${weekKey}`,
    `Topic: ${topic}`,
    "",
    content,
    "",
    "Draft only. Not posted to Facebook.",
  ].join("\n");

  if (!text.trim()) {
    return { ok: false, reason: "draft text is empty" };
  }
  if (text.length > REPORT_TEXT_MAX) {
    return { ok: false, reason: "draft is too large to email" };
  }

  const body = JSON.stringify({ subject, text });
  if (Buffer.byteLength(body, "utf8") > REPORT_BODY_MAX_BYTES) {
    return { ok: false, reason: "draft is too large to email" };
  }
  return { ok: true, body };
}

function statusReason(status: number): string {
  if (status === 400) return "mail relay rejected the draft (400)";
  if (status === 403) return "mail relay rejected the token (403)";
  if (status === 413) return "draft is too large to email (413)";
  if (status === 429) return "mail relay rate limit reached (429)";
  if (status === 503) return "mail relay is unavailable (503)";
  return `mail relay failed (${status})`;
}

function oneLine(value: string | undefined): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\r\n\0]/g, " ").trim();
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  if ("code" in error && typeof error.code === "string") return error.code;
  if ("cause" in error) return errorCode(error.cause);
  return "";
}

function safeMailError(error: unknown): string {
  if (!(error instanceof Error)) return "mail failed";
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return "mail timeout";
  }
  const code = errorCode(error);
  if (
    code === "ENOTFOUND" ||
    code === "ECONNREFUSED" ||
    code === "ETIMEDOUT" ||
    code === "EAI_AGAIN" ||
    code === "ECONNRESET"
  ) {
    return `mail failed (${code})`;
  }
  return "mail failed";
}
