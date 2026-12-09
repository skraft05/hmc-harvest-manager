---
cron: "0 15 * * 1"
---

Write this week's Facebook post draft for Simple Harvest.

Call list_drafts first. Choose a commodity and a scene that the recent drafts did not use. Write one post in the business voice from your instructions. Call save_draft with the topic and the post body. Do not pass replace. save_draft emails the draft via Resend when RESEND_API_KEY and MAIL_FROM are set. You do not send mail yourself. Do not post to Facebook.

Your final message is the post, then the line `Draft only. Not posted.`, then the mail line from your instructions.
