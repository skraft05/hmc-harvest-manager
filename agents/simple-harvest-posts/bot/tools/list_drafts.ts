import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { listDrafts } from "../lib/drafts.js";

export default defineTool({
  description:
    "Read recent Simple Harvest Facebook drafts. Call this before you write so you do not repeat a topic.",
  effect: "read",
  inputSchema: z.object({
    limit: z.number().int().min(1).max(24).optional(),
  }),
  async execute(input, ctx) {
    const drafts = await listDrafts(ctx.host.kv, input.limit ?? 8);
    return { drafts };
  },
});
