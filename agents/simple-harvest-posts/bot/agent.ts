import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
  hosting: {
    // Gmail SMTP is raw TCP, so the host needs a port.
    egressDomains: ["smtp.gmail.com:587", "smtp.gmail.com:465"], // pragma: allowlist secret
    secretNames: [
      "SMTP_HOST",
      "SMTP_PORT",
      "SMTP_USER",
      "SMTP_PASS",
      "MAIL_FROM",
    ],
  },
});
