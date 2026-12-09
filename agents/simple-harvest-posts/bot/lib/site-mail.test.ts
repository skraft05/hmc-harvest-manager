import assert from "node:assert/strict";
import test from "node:test";
import {
  DRAFT_TO,
  RESEND_URL,
  mailConfig,
  sendDraftMail,
} from "./site-mail.js";

const VALID_KEY = "re_test_1234567890abcdef1234567890";
const VALID_FROM = "onboarding@resend.dev";
const SAMPLE_DRAFT = {
  weekKey: "2026-W50",
  topic: "High Moisture Corn",
  body: "The truck is still on the scale.\n\nhttps://simple-harvest.apps.grok.bot",
};

test("mailConfig rejects missing, blank, or multiline RESEND_API_KEY / MAIL_FROM", () => {
  assert.deepEqual(mailConfig({}), {
    ok: false,
    reason: "mail not configured",
  });
  assert.deepEqual(mailConfig({ RESEND_API_KEY: VALID_KEY }), {
    ok: false,
    reason: "mail not configured",
  });
  assert.deepEqual(mailConfig({ MAIL_FROM: VALID_FROM }), {
    ok: false,
    reason: "mail not configured",
  });
  assert.deepEqual(
    mailConfig({ RESEND_API_KEY: "   ", MAIL_FROM: VALID_FROM }),
    { ok: false, reason: "mail not configured" },
  );
  assert.deepEqual(
    mailConfig({
      RESEND_API_KEY: `${VALID_KEY}\nnext`,
      MAIL_FROM: VALID_FROM,
    }),
    { ok: false, reason: "mail configuration is not valid" },
  );
  assert.deepEqual(
    mailConfig({
      RESEND_API_KEY: `  ${VALID_KEY}  `,
      MAIL_FROM: `  ${VALID_FROM}  `,
    }),
    { ok: true, apiKey: VALID_KEY, from: VALID_FROM },
  );
});

test("sendDraftMail returns mail not configured without calling fetch", async () => {
  let called = false;
  const mockFetch = (async () => {
    called = true;
    return new Response(JSON.stringify({ id: "em_123" }), { status: 200 });
  }) as typeof fetch;

  const result = await sendDraftMail(SAMPLE_DRAFT, {}, mockFetch);
  assert.deepEqual(result, {
    sent: false,
    reason: "mail not configured",
  });
  assert.equal(called, false);
});

test("sendDraftMail posts matching headers, options, and JSON payload to Resend", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const mockFetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ id: "em_abc123" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const result = await sendDraftMail(
    SAMPLE_DRAFT,
    { RESEND_API_KEY: VALID_KEY, MAIL_FROM: VALID_FROM },
    mockFetch,
  );

  assert.deepEqual(result, { sent: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, RESEND_URL);
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.redirect, "error");
  assert.equal(calls[0].init?.cache, "no-store");
  assert.equal(calls[0].init?.credentials, "omit");
  assert.ok(calls[0].init?.signal instanceof AbortSignal);

  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers.Authorization, `Bearer ${VALID_KEY}`);
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(headers.Accept, "application/json");

  const parsed = JSON.parse(String(calls[0].init?.body)) as {
    from: string;
    to: string;
    subject: string;
    text: string;
  };
  assert.equal(parsed.from, VALID_FROM);
  assert.equal(parsed.to, DRAFT_TO);
  assert.equal(parsed.subject, "Simple Harvest Facebook draft 2026-W50");
  assert.ok(parsed.subject.length <= 100);
  assert.ok(parsed.text.includes("Week: 2026-W50"));
  assert.ok(parsed.text.includes("Topic: High Moisture Corn"));
  assert.ok(parsed.text.includes("The truck is still on the scale."));
  assert.ok(parsed.text.includes("Draft only. Not posted to Facebook."));
});

test("sendDraftMail handles non-2xx responses and unexpected 200 bodies cleanly", async () => {
  const cases: Array<[number, string, string]> = [
    [400, '{"message":"bad"}', "mail provider rejected the draft (400)"],
    [401, '{"message":"unauthorized"}', "mail provider rejected the API key (401)"],
    [403, '{"message":"forbidden"}', "mail provider rejected the API key (403)"],
    [413, '{"message":"large"}', "draft is too large to email (413)"],
    [422, '{"message":"invalid"}', "mail provider rejected the draft (422)"],
    [429, '{"message":"rate"}', "mail provider rate limit reached (429)"],
    [503, '{"message":"unavailable"}', "mail provider is unavailable (503)"],
    [500, "internal error", "mail provider failed (500)"],
    [200, "{}", "mail provider returned an unexpected response"],
    [200, "not-json", "mail provider returned an unexpected response"],
  ];

  for (const [status, body, expected] of cases) {
    const mockFetch = (async () => new Response(body, { status })) as typeof fetch;
    const result = await sendDraftMail(
      SAMPLE_DRAFT,
      { RESEND_API_KEY: VALID_KEY, MAIL_FROM: VALID_FROM },
      mockFetch,
    );
    assert.deepEqual(result, { sent: false, reason: expected });
    assert.ok(!String(result.reason).includes(VALID_KEY));
  }
});

test("sendDraftMail handles timeout and network errors without leaking the API key", async () => {
  const timeoutFetch = (async () => {
    const err = new Error(`timed out with ${VALID_KEY}`);
    err.name = "TimeoutError";
    throw err;
  }) as typeof fetch;
  const timeoutResult = await sendDraftMail(
    SAMPLE_DRAFT,
    { RESEND_API_KEY: VALID_KEY, MAIL_FROM: VALID_FROM },
    timeoutFetch,
  );
  assert.deepEqual(timeoutResult, { sent: false, reason: "mail timeout" });

  const netFetch = (async () => {
    const cause = Object.assign(new Error(`dns failed ${VALID_KEY}`), {
      code: "ENOTFOUND",
    });
    throw new TypeError("fetch failed", { cause });
  }) as typeof fetch;
  const netResult = await sendDraftMail(
    SAMPLE_DRAFT,
    { RESEND_API_KEY: VALID_KEY, MAIL_FROM: VALID_FROM },
    netFetch,
  );
  assert.deepEqual(netResult, {
    sent: false,
    reason: "mail failed (ENOTFOUND)",
  });
  assert.ok(!String(netResult.reason).includes(VALID_KEY));
});

test("sendDraftMail rejects oversized drafts before calling fetch", async () => {
  let called = false;
  const mockFetch = (async () => {
    called = true;
    return new Response(JSON.stringify({ id: "em_123" }), { status: 200 });
  }) as typeof fetch;

  const result = await sendDraftMail(
    { ...SAMPLE_DRAFT, body: "x".repeat(40001) },
    { RESEND_API_KEY: VALID_KEY, MAIL_FROM: VALID_FROM },
    mockFetch,
  );
  assert.deepEqual(result, {
    sent: false,
    reason: "draft is too large to email",
  });
  assert.equal(called, false);
});
