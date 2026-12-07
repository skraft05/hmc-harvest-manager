import type { HostKvApi, JsonValue } from "@grok/agent-sdk";

const KEY = "facebook-drafts";
const MAX_DRAFTS = 24;

export const SITE_URL = "https://simple-harvest.apps.grok.bot";

const PHONE =
  /(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}/;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PRICE = /\$\s?\d/;

export type DraftRecord = {
  weekKey: string;
  topic: string;
  body: string;
  savedAt: string;
  emailedAt?: string;
};

export type SaveDraftResult = {
  saved: boolean;
  duplicate: boolean;
  reason?: string;
  draft?: DraftRecord;
};

type DraftStore = {
  drafts: DraftRecord[];
};

export function isoWeekKey(date: Date): string {
  const utc = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(
    ((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
  );
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function draftProblems(body: string): string | undefined {
  if (!body.includes(SITE_URL)) {
    return `The post must include ${SITE_URL}`;
  }
  if (PHONE.test(body)) {
    return "Remove the phone number. Simple Harvest does not publish one.";
  }
  if (EMAIL.test(body)) {
    return "Remove the email address. Do not invent a contact address.";
  }
  if (PRICE.test(body)) {
    return "Remove the price. The post does not name a dollar amount.";
  }
  return undefined;
}

export async function listDrafts(
  kv: HostKvApi,
  limit: number,
): Promise<DraftRecord[]> {
  const store = await readStore(kv);
  return store.drafts.slice(-limit).reverse();
}

export async function saveDraft(
  kv: HostKvApi,
  input: { topic: string; body: string; replace?: boolean },
  now: Date,
): Promise<SaveDraftResult> {
  const topic = input.topic.trim();
  const body = input.body.trim();
  const problem = draftProblems(body);
  if (problem) {
    return { saved: false, duplicate: false, reason: problem };
  }

  const weekKey = isoWeekKey(now);
  const store = await readStore(kv);
  const existing = [...store.drafts]
    .reverse()
    .find((draft) => draft.weekKey === weekKey);

  if (existing && normalize(existing.body) === normalize(body)) {
    return { saved: false, duplicate: true, draft: existing };
  }
  if (existing && input.replace !== true) {
    return {
      saved: false,
      duplicate: false,
      reason:
        "This week already has a draft. Call save_draft with replace: true only when the person asked for a replacement.",
      draft: existing,
    };
  }

  const draft: DraftRecord = {
    weekKey,
    topic,
    body,
    savedAt: now.toISOString(),
  };
  const withoutWeek = existing
    ? store.drafts.filter((item) => item.weekKey !== weekKey)
    : store.drafts;
  const drafts = [...withoutWeek, draft].slice(-MAX_DRAFTS);
  await kv.put(KEY, { drafts });
  return { saved: true, duplicate: false, draft };
}

export async function markDraftEmailed(
  kv: HostKvApi,
  weekKey: string,
  emailedAt: string,
): Promise<void> {
  const store = await readStore(kv);
  const drafts = store.drafts.map((draft) =>
    draft.weekKey === weekKey ? { ...draft, emailedAt } : draft,
  );
  await kv.put(KEY, { drafts });
}

async function readStore(kv: HostKvApi): Promise<DraftStore> {
  const value = await kv.get(KEY);
  if (!isStore(value)) return { drafts: [] };
  return { drafts: value.drafts.filter(isDraft) };
}

function normalize(body: string): string {
  return body.replace(/\s+/g, " ").trim();
}

function isStore(
  value: JsonValue | undefined,
): value is { drafts: JsonValue[] } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Array.isArray(value.drafts);
}

function isDraft(value: JsonValue): value is DraftRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const emailedAt = value.emailedAt;
  return (
    typeof value.weekKey === "string" &&
    typeof value.topic === "string" &&
    typeof value.body === "string" &&
    typeof value.savedAt === "string" &&
    (emailedAt === undefined || typeof emailedAt === "string")
  );
}
