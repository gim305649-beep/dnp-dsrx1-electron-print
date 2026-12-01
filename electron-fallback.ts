// Fallback: Electron's built-in silent print.
//
// Use this only when the PowerShell path fails. Chromium applies its own scaling and margins,
// so the result depends on driver settings and is less predictable than printImage().

import { BrowserWindow } from 'electron'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { extname, join } from 'node:path'
import { clampCopies, type Fit } from './print'

export interface ElectronPrintOptions {
  printerName?: string
  copies?: number
  landscape?: boolean
  fit?: Fit
  maxCopies?: number
  tmpDir?: string
}

export async function printWithElectron(
  imagePath: string,
  opts: ElectronPrintOptions = {}
): Promise<{ success: boolean; failureReason?: string }> {
  const tmpDir = opts.tmpDir || join(os.tmpdir(), 'dyesub-print')
  const copies = clampCopies(opts.copies ?? 1, opts.maxCopies ?? 30)
  const fit: Fit = opts.fit === 'contain' ? 'contain' : 'cover'
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const imgName = `img_${stamp}${extname(imagePath) || '.jpg'}`
  const imgCopy = join(tmpDir, imgName)
  const htmlPath = join(tmpDir, `print_${stamp}.html`)

  fs.mkdirSync(tmpDir, { recursive: true })
  fs.copyFileSync(imagePath, imgCopy)

  // One <img> per copy, one page each
  const pages = Array(copies).fill(`<img src="./${imgName}" />`).join('\n')
  fs.writeFileSync(
    htmlPath,
    `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  @page { size: auto; margin: 0; }
  html, body { margin:0; padding:0; width:100%; height:100%; overflow:hidden;
    background:#000 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  img { width:100%; height:100%; object-fit:${fit}; display:block;
    margin:0; padding:0; border:none; background:#000; page-break-after: always; }
  img:last-of-type { page-break-after: auto; }
</style></head><body>${pages}</body></html>`,
    'utf-8'
  )

  const win = new BrowserWindow({
    width: opts.landscape ? 1200 : 800,
    height: opts.landscape ? 800 : 1200,
    useContentSize: true,
    show: false
  })

  const cleanup = () => {
    try { if (!win.isDestroyed()) win.destroy() } catch { /* ignore */ }
    for (const f of [htmlPath, imgCopy]) {
      try { fs.unlinkSync(f) } catch { /* ignore */ }
    }
  }

  try {
    await win.loadFile(htmlPath)
    // Give the image time to decode before printing
    await new Promise((r) => setTimeout(r, 2000))

    const options: Electron.WebContentsPrintOptions = {
      silent: true,
      printBackground: true,
      copies: 1,
      landscape: !!opts.landscape,
      scaleFactor: 100,
      margins: { marginType: 'none' }
    }
    if (opts.printerName) options.deviceName = opts.printerName

    const result = await new Promise<{ success: boolean; failureReason?: string }>((resolve) => {
      win.webContents.print(options, (success, failureReason) => resolve({ success, failureReason }))
    })
    // The print callback can fire before Chromium is done with the window
    setTimeout(cleanup, 3000)
    return result
  } catch (err: any) {
    cleanup()
    return { success: false, failureReason: String(err?.message || err) }
  }
}
