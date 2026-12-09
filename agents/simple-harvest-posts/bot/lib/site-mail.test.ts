import assert from "node:assert/strict";
import test from "node:test";
import {
  REPORT_CLIENT_HEADER,
  REPORT_CLIENT_NAME,
  REPORT_TOKEN_HEADER,
  REPORT_URL,
  mailToken,
  sendDraftMail,
} from "./site-mail.js";

const VALID_TOKEN = "a".repeat(32);
const SAMPLE_DRAFT = {
  weekKey: "2026-W50",
  topic: "High Moisture Corn",
  body: "The truck is still on the scale.\n\nhttps://simple-harvest.apps.grok.bot",
};

test("mailToken rejects missing, blank, short, or multiline tokens", () => {
  assert.deepEqual(mailToken({}), {
    ok: false,
    reason: "REPORT_ADDRESS_TOKEN is not set",
  });
  assert.deepEqual(mailToken({ REPORT_ADDRESS_TOKEN: "   " }), {
    ok: false,
    reason: "REPORT_ADDRESS_TOKEN is not set",
  });
  assert.deepEqual(mailToken({ REPORT_ADDRESS_TOKEN: "short-token" }), {
    ok: false,
    reason: "REPORT_ADDRESS_TOKEN is not valid",
  });
  assert.deepEqual(
    mailToken({ REPORT_ADDRESS_TOKEN: `${"a".repeat(20)}\n${"b".repeat(20)}` }),
    { ok: false, reason: "REPORT_ADDRESS_TOKEN is not valid" },
  );
  assert.deepEqual(mailToken({ REPORT_ADDRESS_TOKEN: `  ${VALID_TOKEN}  ` }), {
    ok: true,
    token: VALID_TOKEN,
  });
});

test("sendDraftMail returns missing-token reason without calling fetch", async () => {
  let called = false;
  const mockFetch = (async () => {
    called = true;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const result = await sendDraftMail(SAMPLE_DRAFT, {}, mockFetch);
  assert.deepEqual(result, {
    sent: false,
    reason: "REPORT_ADDRESS_TOKEN is not set",
  });
  assert.equal(called, false);
});

test("sendDraftMail posts matching headers, options, and JSON payload to /api/report", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const mockFetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const result = await sendDraftMail(
    SAMPLE_DRAFT,
    { REPORT_ADDRESS_TOKEN: VALID_TOKEN },
    mockFetch,
  );

  assert.deepEqual(result, { sent: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, REPORT_URL);
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.redirect, "error");
  assert.equal(calls[0].init?.cache, "no-store");
  assert.equal(calls[0].init?.credentials, "omit");
  assert.ok(calls[0].init?.signal instanceof AbortSignal);

  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(headers.Accept, "application/json");
  assert.equal(headers[REPORT_CLIENT_HEADER], REPORT_CLIENT_NAME);
  assert.equal(headers[REPORT_TOKEN_HEADER], VALID_TOKEN);

  const parsed = JSON.parse(String(calls[0].init?.body)) as {
    subject: string;
    text: string;
  };
  assert.equal(parsed.subject, "Simple Harvest Facebook draft 2026-W50");
  assert.ok(parsed.subject.length <= 100);
  assert.ok(parsed.text.includes("Week: 2026-W50"));
  assert.ok(parsed.text.includes("Topic: High Moisture Corn"));
  assert.ok(parsed.text.includes("The truck is still on the scale."));
  assert.ok(parsed.text.includes("Draft only. Not posted to Facebook."));
});

test("sendDraftMail handles non-2xx responses and unexpected 200 bodies cleanly", async () => {
  const cases: Array<[number, string, string]> = [
    [400, '{"error":"bad"}', "mail relay rejected the draft (400)"],
    [403, '{"error":"denied"}', "mail relay rejected the token (403)"],
    [413, '{"error":"large"}', "draft is too large to email (413)"],
    [429, '{"error":"rate"}', "mail relay rate limit reached (429)"],
    [503, '{"error":"unavailable"}', "mail relay is unavailable (503)"],
    [500, "internal error", "mail relay failed (500)"],
    [200, '{"ok":false}', "mail relay returned an unexpected response"],
    [200, "not-json", "mail relay returned an unexpected response"],
  ];

  for (const [status, body, expected] of cases) {
    const mockFetch = (async () => new Response(body, { status })) as typeof fetch;
    const result = await sendDraftMail(
      SAMPLE_DRAFT,
      { REPORT_ADDRESS_TOKEN: VALID_TOKEN },
      mockFetch,
    );
    assert.deepEqual(result, { sent: false, reason: expected });
    assert.ok(!String(result.reason).includes(VALID_TOKEN));
  }
});

test("sendDraftMail handles timeout and network errors without leaking the token", async () => {
  const timeoutFetch = (async () => {
    const err = new Error(`timed out with ${VALID_TOKEN}`);
    err.name = "TimeoutError";
    throw err;
  }) as typeof fetch;
  const timeoutResult = await sendDraftMail(
    SAMPLE_DRAFT,
    { REPORT_ADDRESS_TOKEN: VALID_TOKEN },
    timeoutFetch,
  );
  assert.deepEqual(timeoutResult, { sent: false, reason: "mail timeout" });

  const netFetch = (async () => {
    const cause = Object.assign(new Error(`dns failed ${VALID_TOKEN}`), {
      code: "ENOTFOUND",
    });
    throw new TypeError("fetch failed", { cause });
  }) as typeof fetch;
  const netResult = await sendDraftMail(
    SAMPLE_DRAFT,
    { REPORT_ADDRESS_TOKEN: VALID_TOKEN },
    netFetch,
  );
  assert.deepEqual(netResult, {
    sent: false,
    reason: "mail failed (ENOTFOUND)",
  });
  assert.ok(!String(netResult.reason).includes(VALID_TOKEN));
});

test("sendDraftMail rejects oversized drafts before calling fetch", async () => {
  let called = false;
  const mockFetch = (async () => {
    called = true;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const result = await sendDraftMail(
    { ...SAMPLE_DRAFT, body: "x".repeat(40001) },
    { REPORT_ADDRESS_TOKEN: VALID_TOKEN },
    mockFetch,
  );
  assert.deepEqual(result, {
    sent: false,
    reason: "draft is too large to email",
  });
  assert.equal(called, false);
});
