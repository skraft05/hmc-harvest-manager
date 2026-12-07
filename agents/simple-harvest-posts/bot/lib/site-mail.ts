import net from "node:net";
import tls from "node:tls";

/**
 * Same SMTP dialogue as site/mail.mjs. Settings come from the environment.
 * If any setting is missing, this sends nothing. It never prints them.
 * Read the settings inside the call. Hosted secrets are not available at import time.
 */
export const DRAFT_TO = "simpleharvestmanager@gmail.com"; // pragma: allowlist secret

type MailSettings = {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  to: string;
};

type MailIo = {
  next: () => Promise<{ code: number; lines: string[] }>;
  stop: () => void;
};

type Opened = {
  socket: net.Socket;
  io: MailIo;
};

export type DraftMailResult = {
  sent: boolean;
  reason?: string;
};

export function mailSettings(
  env: NodeJS.ProcessEnv = process.env,
): MailSettings | null {
  const host = oneLine(env.SMTP_HOST);
  const portText = oneLine(env.SMTP_PORT);
  const user = oneLine(env.SMTP_USER);
  const from = oneLine(env.MAIL_FROM);
  const pass = typeof env.SMTP_PASS === "string" ? env.SMTP_PASS : "";
  if (!host || !portText || !user || !pass || !from) return null;
  if (/[\r\n\0]/.test(pass)) return null;
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!mailbox(from) || !mailbox(DRAFT_TO)) return null;
  return { host, port, user, pass, from, to: DRAFT_TO };
}

export async function sendDraftMail(
  draft: { weekKey: string; topic: string; body: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<DraftMailResult> {
  const settings = mailSettings(env);
  if (!settings) return { sent: false, reason: "SMTP is not set" };
  const timeoutMs = 15000;
  let socket: net.Socket | undefined;
  try {
    await withTimeout(timeoutMs, (async () => {
      const opened =
        settings.port === 465
          ? await openTls(settings)
          : await openPlain(settings);
      socket = opened.socket;
      await deliver(opened, settings, draft);
    })());
  } catch (error) {
    return { sent: false, reason: safeMailError(error) };
  } finally {
    socket?.destroy();
  }
  return { sent: true };
}

async function deliver(
  opened: Opened,
  settings: MailSettings,
  draft: { weekKey: string; topic: string; body: string },
): Promise<void> {
  let socket = opened.socket;
  let io = opened.io;
  const secure = settings.port === 465;
  await expectCode(io, 220, "greeting");
  let caps = await ehlo(io, socket);
  if (!secure) {
    if (!caps.some((line) => line.toUpperCase().includes("STARTTLS"))) {
      throw new Error("mail unavailable");
    }
    await command(io, socket, "STARTTLS", 220, "starttls");
    io.stop();
    const upgraded = await openTls(settings, socket);
    socket = upgraded.socket;
    io = upgraded.io;
    caps = await ehlo(io, socket);
  }
  if (!caps.some((line) => line.toUpperCase().includes("AUTH"))) {
    throw new Error("mail unavailable");
  }
  await command(io, socket, "AUTH LOGIN", 334, "auth");
  await command(io, socket, Buffer.from(settings.user).toString("base64"), 334, "auth-user");
  await command(
    io,
    socket,
    Buffer.from(settings.pass).toString("base64"),
    235,
    "auth-pass",
  );
  await command(io, socket, `MAIL FROM:<${settings.from}>`, 250, "from");
  await command(io, socket, `RCPT TO:<${settings.to}>`, 250, "to");
  await command(io, socket, "DATA", 354, "data");
  socket.write(messageBytes(settings, draft));
  await expectCode(io, 250, "body");
  await command(io, socket, "QUIT", 221, "quit").catch(() => undefined);
}

function messageBytes(
  settings: MailSettings,
  draft: { weekKey: string; topic: string; body: string },
): string {
  const weekKey = oneLine(draft.weekKey) || "this week";
  const topic = oneLine(draft.topic) || "Weekly draft";
  const text = String(draft.body || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const body = [
    `Week: ${weekKey}`,
    `Topic: ${topic}`,
    "",
    text,
    "",
    "Draft only. Not posted to Facebook.",
    "",
  ].join("\n");
  const stuffed = body
    .split("\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
  return [
    `From: ${settings.from}`,
    `To: ${settings.to}`,
    `Subject: Simple Harvest Facebook draft ${weekKey}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    `Date: ${new Date().toUTCString()}`,
    "",
    stuffed,
    ".",
    "",
  ].join("\r\n");
}

async function ehlo(io: MailIo, socket: net.Socket): Promise<string[]> {
  const response = await command(io, socket, "EHLO simple-harvest", 250, "ehlo");
  return response.lines;
}

async function command(
  io: MailIo,
  socket: net.Socket,
  line: string,
  code: number,
  phase: string,
): Promise<{ code: number; lines: string[] }> {
  socket.write(`${line}\r\n`);
  return expectCode(io, code, phase);
}

async function expectCode(
  io: MailIo,
  code: number,
  phase: string,
): Promise<{ code: number; lines: string[] }> {
  const response = await io.next();
  if (response.code !== code) {
    throw new Error(`mail refused at ${phase} (${response.code})`);
  }
  return response;
}

function openPlain(settings: MailSettings): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: settings.host, port: settings.port });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    socket.once("error", fail);
    socket.once("connect", () => {
      socket.off("error", fail);
      resolve({ socket, io: reader(socket) });
    });
  });
}

function openTls(
  settings: MailSettings,
  existing?: net.Socket,
): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: settings.host,
      port: existing ? undefined : settings.port,
      socket: existing,
      servername: settings.host,
      rejectUnauthorized: true,
    });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    socket.once("error", fail);
    socket.once("secureConnect", () => {
      socket.off("error", fail);
      resolve({ socket, io: reader(socket) });
    });
  });
}

function reader(socket: net.Socket): MailIo {
  let buf = "";
  let waiting: {
    resolve: (value: { code: number; lines: string[] }) => void;
    reject: (error: Error) => void;
  } | null = null;
  const onData = (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    pump();
  };
  const onError = (error: Error) => finishReject(error);
  const onClose = () => finishReject(new Error("mail closed"));
  function finishReject(error: Error) {
    if (!waiting) return;
    const current = waiting;
    waiting = null;
    current.reject(error);
  }
  function pump() {
    if (!waiting) return;
    const lines: string[] = [];
    while (waiting) {
      const idx = buf.indexOf("\n");
      if (idx === -1) return;
      let line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      lines.push(line);
      if (line.length >= 4 && line[3] === " ") {
        const current = waiting;
        waiting = null;
        current.resolve({ code: Number(line.slice(0, 3)), lines });
        return;
      }
    }
  }
  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("close", onClose);
  return {
    next() {
      return new Promise((resolve, reject) => {
        if (socket.destroyed) {
          reject(new Error("mail closed"));
          return;
        }
        waiting = { resolve, reject };
        pump();
      });
    },
    stop() {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    },
  };
}

function oneLine(value: string | undefined): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\r\n\0]/g, " ").trim();
}

function mailbox(value: string): boolean {
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value);
}

function withTimeout<T>(ms: number, promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("mail timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("mail failed"));
      },
    );
  });
}

function safeMailError(error: unknown): string {
  if (!(error instanceof Error)) return "mail failed";
  if (error.message === "mail refused at auth-pass (535)") {
    return "the mail server rejected the SMTP login";
  }
  if (
    error.message === "mail timeout" ||
    error.message === "mail unavailable" ||
    error.message === "mail closed" ||
    /^mail refused at [a-z-]+ \(\d{3}\)$/.test(error.message)
  ) {
    return error.message;
  }
  const code =
    "code" in error && typeof error.code === "string" ? error.code : "";
  if (
    code === "ENOTFOUND" ||
    code === "ECONNREFUSED" ||
    code === "ETIMEDOUT" ||
    code === "EAI_AGAIN"
  ) {
    return `mail failed (${code})`;
  }
  return "mail failed";
}
