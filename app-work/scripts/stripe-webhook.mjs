#!/usr/bin/env node
/**
 * Receive Stripe webhooks and email the unlock code for that computer.
 *
 * From app-work, on the machine that has a public https address:
 *   node scripts/stripe-webhook.mjs
 *
 * The process reads its settings from the environment. Do not put those
 * values in this repo and do not paste them into a chat.
 *   STRIPE_WEBHOOK_SECRET   signing secret of the webhook endpoint
 *   SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS MAIL_FROM
 *   STRIPE_LICENSE_FILE     optional record of computers and payments
 *   PORT                    optional, 8787
 *
 * Stripe calls POST /stripe/webhook. A paid event emails the code. A
 * declined or failed event does not. The owner unlock is never emailed.
 */
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { blankStore, receiveStripeWebhook, smtpSend } = require('../electron/stripeWebhook.cjs')

const secret = process.env.STRIPE_WEBHOOK_SECRET || ''
const file = process.env.STRIPE_LICENSE_FILE || path.join(os.homedir(), '.simple-harvest', 'stripe-licenses.json')
const port = Number(process.env.PORT) || 8787

function loadStore() {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return blankStore()
  }
}

function saveStore(store) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(store))
}

if (!secret) {
  console.error('STRIPE_WEBHOOK_SECRET is not set. Put the webhook signing secret in the environment on this machine.')
  process.exit(1)
}

const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url.split('?')[0] !== '/stripe/webhook') {
    res.writeHead(404)
    res.end('not found')
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const rawBody = Buffer.concat(chunks).toString('utf8')
  const result = receiveStripeWebhook({
    rawBody,
    signature: req.headers['stripe-signature'],
    secret,
    store: loadStore(),
  })
  if (result.status !== 200) {
    res.writeHead(result.status)
    res.end('rejected')
    return
  }
  if (result.action === 'email') {
    try {
      await smtpSend({
        host: process.env.SMTP_HOST,
        port: process.env.SMTP_PORT,
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
        from: process.env.MAIL_FROM,
        to: result.email.to,
        subject: result.email.subject,
        text: result.email.text,
        secure: process.env.SMTP_SECURE === '1',
      })
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'The unlock email was not sent.')
      res.writeHead(500)
      res.end('mail failed')
      return
    }
  }
  saveStore(result.store)
  res.writeHead(200)
  res.end('ok')
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Stripe webhook listening on 127.0.0.1:${port}/stripe/webhook`)
})
