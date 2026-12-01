// Example: wiring it up in the Electron main process.
// The renderer sends a data URL of the finished print sheet; the main process saves it and prints.

import { ipcMain } from 'electron'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { join } from 'node:path'
import { checkPrinter, clampCopies, printImage } from '../src/print'
import { printWithElectron } from '../src/electron-fallback'

ipcMain.handle('print-photo', async (_event, payload) => {
  const { dataUrl, copies = 1, printerName = '', landscape = false } = payload || {}
  if (!dataUrl) return { success: false, failureReason: 'no image data' }

  const buf = Buffer.from(String(dataUrl).split(',')[1] || '', 'base64')
  if (buf.length < 100) return { success: false, failureReason: 'image data too small' }

  const jpgPath = join(os.tmpdir(), `sheet_${Date.now()}.jpg`)
  fs.writeFileSync(jpgPath, buf)

  try {
    // 1st choice: PowerShell + System.Drawing
    const n = clampCopies(copies)
    const res = await printImage(jpgPath, { printerName, copies: n, fit: 'cover' })
    console.log('[print]', res.output.replace(/\r?\n/g, ' | '))
    if (res.success) return { success: true }

    // 2nd choice: Electron's own silent print
    return await printWithElectron(jpgPath, { printerName, copies: n, landscape, fit: 'cover' })
  } finally {
    try { fs.unlinkSync(jpgPath) } catch { /* ignore */ }
  }
})

// Poll this before taking payment, so nobody pays for a print that can't come out
ipcMain.handle('printer-status', () => checkPrinter({ queuePattern: 'DS-?RX1' }))
