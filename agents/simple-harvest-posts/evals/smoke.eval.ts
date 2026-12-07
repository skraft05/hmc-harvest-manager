import { defineEval, includes } from "@grok/agent-sdk/evals";

const SITE = "https://simple-harvest.apps.grok.bot";
const PHONE =
  /(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}/;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

export default defineEval({
  tags: ["smoke"],
  description: "A weekly Facebook draft is saved and is not posted.",
  async test(t) {
    await t.send(
      "Write this week's Facebook post draft for Simple Harvest. Save it. Do not post it.",
    );
    t.succeeded();
    t.calledTool("list_drafts");
    t.toolOrder(["list_drafts", "save_draft"]);
    t.calledTool("save_draft", {
      output: (output) => {
        if (!output || typeof output !== "object") return false;
        const record = output as {
          saved?: boolean;
          duplicate?: boolean;
          draft?: { body?: string };
        };
        const body = record.draft?.body ?? "";
        const kept = record.saved === true || record.duplicate === true;
        return (
          kept &&
          body.includes(SITE) &&
          !PHONE.test(body) &&
          !EMAIL.test(body) &&
          !body.includes("$") &&
          !body.includes("Draft only")
        );
      },
    });
    t.check(t.reply, includes("Draft only. Not posted."));
  },
});
