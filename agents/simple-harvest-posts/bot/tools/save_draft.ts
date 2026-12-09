import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import {
  isoWeekKey,
  markDraftEmailed,
  saveDraft,
  type DraftRecord,
} from "../lib/drafts.js";
import { sendDraftMail, type DraftMailResult } from "../lib/site-mail.js";

type SaveDraftToolResult = {
  saved: boolean;
  duplicate: boolean;
  reason?: string;
  dryRun?: boolean;
  draft?: DraftRecord;
  mail: DraftMailResult & { already?: boolean };
};

export default defineTool({
  description:
    "Save one Facebook post draft for this ISO week and email that draft through the Simple Harvest site /api/report endpoint when REPORT_ADDRESS_TOKEN is set. This does not post to Facebook. The same body saved again in the same week is kept once.",
  effect: "idempotent",
  inputSchema: z.object({
    topic: z.string().min(1).max(80),
    body: z.string().min(40).max(2200),
    replace: z.boolean().optional(),
  }),
  dryRunResult: ({ topic, body }): SaveDraftToolResult => ({
    saved: false,
    duplicate: false,
    dryRun: true,
    draft: {
      weekKey: isoWeekKey(new Date()),
      topic,
      body,
      savedAt: "",
    },
    mail: { sent: false, reason: "dry run" },
  }),
  async execute(input, ctx): Promise<SaveDraftToolResult> {
    const result = await saveDraft(ctx.host.kv, input, new Date());
    if (!result.draft || (!result.saved && !result.duplicate)) {
      return { ...result, mail: { sent: false } };
    }
    if (ctx.session.purpose === "eval") {
      return { ...result, mail: { sent: false, reason: "skipped during eval" } };
    }
    if (result.draft.emailedAt) {
      return { ...result, mail: { sent: true, already: true } };
    }
    const mail = await sendDraftMail(result.draft);
    if (!mail.sent) return { ...result, mail };
    const emailedAt = new Date().toISOString();
    await markDraftEmailed(ctx.host.kv, result.draft.weekKey, emailedAt);
    return {
      ...result,
      draft: { ...result.draft, emailedAt },
      mail,
    };
  },
});
