/**
 * Emails a saved weekly draft over HTTPS using the Resend API.
 * Read RESEND_API_KEY and MAIL_FROM inside the call; hosted secrets arrive
 * per request after modules load. Never print or return the API key.
 */
export const RESEND_URL = "https://api.resend.com/emails";
export const DRAFT_TO = "simpleharvestmanager@gmail.com"; // pragma: allowlist secret

const SUBJECT_MAX = 100;
const TEXT_MAX = 40000;
const BODY_MAX_BYTES = 64000;
const TIMEOUT_MS = 15000;

export type DraftMailResult = {
  sent: boolean;
  reason?: string;
};

type MailConfigCheck =
  | { ok: true; apiKey: string; from: string }
  | { ok: false; reason: string };

export function mailConfig(
  env: NodeJS.ProcessEnv = process.env,
): MailConfigCheck {
  const rawKey = env.RESEND_API_KEY;
  const rawFrom = env.MAIL_FROM;
  if (
    typeof rawKey !== "string" ||
    !rawKey.trim() ||
    typeof rawFrom !== "string" ||
    !rawFrom.trim()
  ) {
    return { ok: false, reason: "mail not configured" };
  }
  const apiKey = rawKey.trim();
  const from = rawFrom.trim();
  if (/[\r\n\0]/.test(apiKey) || /[\r\n\0]/.test(from)) {
    return { ok: false, reason: "mail configuration is not valid" };
  }
  return { ok: true, apiKey, from };
}

export async function sendDraftMail(
  draft: { weekKey: string; topic: string; body: string },
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<DraftMailResult> {
  const checked = mailConfig(env);
  if (!checked.ok) return { sent: false, reason: checked.reason };
  if (typeof fetchImpl !== "function") {
    return { sent: false, reason: "mail failed" };
  }

  const payload = buildPayload(draft, checked.from);
  if (!payload.ok) return { sent: false, reason: payload.reason };

  try {
    const res = await fetchImpl(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${checked.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: payload.body,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (res.ok) {
      let data: unknown = null;
      try {
        data = JSON.parse(await res.text());
      } catch {
        data = null;
      }
      if (
        data &&
        typeof data === "object" &&
        "id" in data &&
        typeof (data as { id?: unknown }).id === "string" &&
        (data as { id: string }).id.length > 0
      ) {
        return { sent: true };
      }
      return { sent: false, reason: "mail provider returned an unexpected response" };
    }

    return { sent: false, reason: statusReason(res.status) };
  } catch (error) {
    return { sent: false, reason: safeMailError(error) };
  }
}

function buildPayload(
  draft: {
    weekKey: string;
    topic: string;
    body: string;
  },
  from: string,
): { ok: true; body: string } | { ok: false; reason: string } {
  const weekKey = oneLine(draft.weekKey) || "this week";
  const topic = oneLine(draft.topic) || "Weekly draft";
  const subject = `Simple Harvest Facebook draft ${weekKey}`.slice(
    0,
    SUBJECT_MAX,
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
  if (text.length > TEXT_MAX) {
    return { ok: false, reason: "draft is too large to email" };
  }

  const body = JSON.stringify({
    from,
    to: DRAFT_TO,
    subject,
    text,
  });
  if (Buffer.byteLength(body, "utf8") > BODY_MAX_BYTES) {
    return { ok: false, reason: "draft is too large to email" };
  }
  return { ok: true, body };
}

function statusReason(status: number): string {
  if (status === 400 || status === 422) {
    return `mail provider rejected the draft (${status})`;
  }
  if (status === 401 || status === 403) {
    return `mail provider rejected the API key (${status})`;
  }
  if (status === 413) return "draft is too large to email (413)";
  if (status === 429) return "mail provider rate limit reached (429)";
  if (status === 503) return "mail provider is unavailable (503)";
  return `mail provider failed (${status})`;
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
