/**
 * Electron IPC wiring for QuickBooks Online OAuth 2.0 and settlement sync.
 */
'use strict'

const qbo = require('./quickbooksOnline.cjs')

function failure(error) {
  return {
    ok: false,
    message: qbo.sanitizeErrorMessage(error),
  }
}

function register({ app, ipcMain, shell, safeStorage }) {
  const userDataDir = () => app.getPath('userData')

  ipcMain.handle('hmc:qbo-status', () => {
    try {
      return {
        ok: true,
        ...qbo.publicConnectionStatus(userDataDir(), { safeStorage }),
      }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:qbo-save-credentials', (_e, payload) => {
    try {
      qbo.saveCredentials(userDataDir(), payload || {}, { safeStorage })
      return {
        ok: true,
        ...qbo.publicConnectionStatus(userDataDir(), { safeStorage }),
      }
    } catch (error) {
      const secret = payload?.clientSecret ? [String(payload.clientSecret)] : []
      return { ok: false, message: qbo.sanitizeErrorMessage(error, secret) }
    }
  })

  ipcMain.handle('hmc:qbo-clear-credentials', () => {
    try {
      qbo.clearCredentials(userDataDir())
      return {
        ok: true,
        ...qbo.publicConnectionStatus(userDataDir(), { safeStorage }),
      }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:qbo-connect', async (_e, payload) => {
    try {
      const status = await qbo.connectOAuth({
        userDataDir: userDataDir(),
        environment: payload?.environment,
        safeStorage,
        openExternal: (url) => shell.openExternal(url),
      })
      return { ok: true, ...status }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:qbo-disconnect', async () => {
    try {
      const status = await qbo.disconnectOAuth({
        userDataDir: userDataDir(),
        safeStorage,
      })
      return { ok: true, ...status }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:qbo-fetch-lists', async () => {
    try {
      const ctx = { userDataDir: userDataDir(), safeStorage }
      const [lists, info, invoiceSequence] = await Promise.all([
        qbo.fetchVendorsAndAccounts(ctx),
        qbo.fetchCompanyInfo(ctx).catch(() => ({})),
        qbo.fetchNextInvoiceNumber(ctx).catch(() => null),
      ])
      return {
        ok: true,
        vendors: lists.vendors,
        accounts: lists.accounts,
        customers: lists.customers,
        items: lists.items,
        companyName: info?.companyName || '',
        realmId: info?.realmId || '',
        invoiceSequence,
      }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:qbo-next-invoice-number', async (_e, payload) => {
    try {
      const p = payload && typeof payload === 'object' ? payload : {}
      const ctx = { userDataDir: userDataDir(), safeStorage }
      const result = await qbo.fetchNextInvoiceNumber(ctx, { fallback: p.fallback })
      return {
        ok: true,
        ...result,
      }
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:qbo-sync-settlements', async (_e, payload) => {
    try {
      const p = payload && typeof payload === 'object' ? payload : {}
      const result = await qbo.syncSettlements({
        entries: Array.isArray(p.entries) ? p.entries : [],
        entryType: p.entryType === 'bill' ? 'bill' : 'check',
        txnDate: p.txnDate || '',
        realmId: p.realmId || '',
        closed: p.closed || {},
        qboConfig: p.qboConfig || {},
        iifConfig: p.iifConfig || {},
        userDataDir: userDataDir(),
        safeStorage,
      })
      return result
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:qbo-find-sent', async (_e, payload) => {
    try {
      const p = payload && typeof payload === 'object' ? payload : {}
      return await qbo.findSent({
        entries: Array.isArray(p.entries) ? p.entries : [],
        resellEntries: Array.isArray(p.resellEntries) ? p.resellEntries : [],
        realmId: p.realmId || '',
        closed: p.closed || {},
        qboConfig: p.qboConfig || {},
        userDataDir: userDataDir(),
        safeStorage,
      })
    } catch (error) {
      return failure(error)
    }
  })

  ipcMain.handle('hmc:qbo-sync-resell-invoices', async (_e, payload) => {
    try {
      const p = payload && typeof payload === 'object' ? payload : {}
      const result = await qbo.syncResellInvoices({
        entries: Array.isArray(p.entries) ? p.entries : [],
        realmId: p.realmId || '',
        qboConfig: p.qboConfig || {},
        iifConfig: p.iifConfig || {},
        userDataDir: userDataDir(),
        safeStorage,
      })
      return result
    } catch (error) {
      return failure(error)
    }
  })
}

module.exports = { register }
