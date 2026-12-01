// Silent, edge-to-edge photo printing on Windows through PowerShell + .NET System.Drawing.
//
// Instead of going through Chromium's print pipeline (webContents.print), this draws the
// image straight onto the page size the printer driver reports (PrintPageEventArgs.PageBounds).
// No CSS, viewport or scale factor gets involved, so the output doesn't get shrunk or cropped
// in surprising ways.

import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { extname, join } from 'node:path'

export type Fit = 'cover' | 'contain'

export interface PrintOptions {
  /** Windows printer queue name. Empty string = default printer. */
  printerName?: string
  /** Number of copies. Clamped to 1..maxCopies. */
  copies?: number
  /** cover = fill the paper, edges get trimmed. contain = whole image, may leave borders. */
  fit?: Fit
  /** Name shown in the Windows print queue. */
  documentName?: string
  /** Upper limit for copies. Default 30. */
  maxCopies?: number
  /** PowerShell timeout in ms. Default 120000. */
  timeoutMs?: number
  /** Folder for the temporary .ps1 and image copy. Default: %TEMP%\dyesub-print */
  tmpDir?: string
}

export interface PrintResult {
  success: boolean
  /** stdout/stderr from PowerShell (paper size, image size, rotation, etc.) */
  output: string
  failureReason?: string
}

const DEFAULT_TMP_DIR = join(os.tmpdir(), 'dyesub-print')

/** Quote a string for a single-quoted PowerShell literal. */
export function psQuote(s: string): string {
  return "'" + String(s).replace(/'/g, "''") + "'"
}

/**
 * Clamp the copy count. Always do this on the main-process side: if the UI sends something
 * that isn't a number you get NaN, and if it sends a huge number that many sheets actually
 * come out. On a DS-RX1 that can burn through a whole ribbon roll.
 */
export function clampCopies(n: unknown, max = 30): number {
  const v = Math.round(Number(n))
  if (!Number.isFinite(v) || v < 1) return 1
  return Math.min(max, v)
}

export function buildPrintScript(
  imgPath: string,
  printerName: string,
  copies: number,
  fit: Fit,
  documentName = 'Photo print'
): string {
  return [
    'Add-Type -AssemblyName System.Drawing',
    "$ErrorActionPreference = 'Stop'",
    '$imgPath = ' + psQuote(imgPath),
    '$printerName = ' + psQuote(printerName),
    '$copies = ' + clampCopies(copies, 1000),
    '$fitMode = ' + psQuote(fit),
    '',
    '$img = [System.Drawing.Image]::FromFile($imgPath)',
    '$doc = New-Object System.Drawing.Printing.PrintDocument',
    "if ($printerName -ne '') { $doc.PrinterSettings.PrinterName = $printerName }",
    "if (-not $doc.PrinterSettings.IsValid) { Write-Output ('PRINT_ERR invalid printer: ' + $printerName); $img.Dispose(); exit 2 }",
    '$doc.DocumentName = ' + psQuote(documentName),
    '$doc.OriginAtMargins = $false',
    '$doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins -ArgumentList 0,0,0,0',
    '',
    '# Rotate automatically when the paper and the photo have different orientation',
    '$paper = $doc.DefaultPageSettings.PaperSize',
    '$paperPortrait = ($paper.Height -ge $paper.Width)',
    '$imgPortrait = ($img.Height -ge $img.Width)',
    '$doc.DefaultPageSettings.Landscape = ($imgPortrait -ne $paperPortrait)',
    '$doc.PrinterSettings.Copies = $copies',
    '',
    "Write-Output ('PRINT_INFO paper=' + $paper.PaperName + ' ' + $paper.Width + 'x' + $paper.Height + ' img=' + $img.Width + 'x' + $img.Height + ' landscape=' + $doc.DefaultPageSettings.Landscape + ' copies=' + $copies)",
    '',
    '$handler = {',
    '  param($sender, $e)',
    '  # PageBounds = the real page size the driver reports, including any overscan area',
    '  $b = $e.PageBounds',
    '  $iw = $img.Width',
    '  $ih = $img.Height',
    '  $sx = $b.Width / $iw',
    '  $sy = $b.Height / $ih',
    "  if ($fitMode -eq 'cover') { $s = [Math]::Max($sx, $sy) } else { $s = [Math]::Min($sx, $sy) }",
    '  $w = $iw * $s',
    '  $h = $ih * $s',
    '  $x = $b.X + ($b.Width - $w) / 2',
    '  $y = $b.Y + ($b.Height - $h) / 2',
    '  $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '  $e.Graphics.FillRectangle([System.Drawing.Brushes]::Black, $b)',
    '  $e.Graphics.DrawImage($img, $x, $y, $w, $h)',
    '  $e.HasMorePages = $false',
    '}',
    '$doc.add_PrintPage($handler)',
    'try {',
    '  $doc.Print()',
    '} finally {',
    '  $doc.Dispose()',
    '  $img.Dispose()',
    '}',
    "Write-Output 'PRINT_OK'"
  ].join('\r\n')
}

function runPowerShellFile(scriptPath: string, timeoutMs: number): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        const out = (String(stdout || '') + String(stderr || '')).trim()
        resolve({ ok: !err && out.includes('PRINT_OK'), out })
      }
    )
  })
}

/**
 * Print an image file silently.
 *
 * The image is copied to a temp file with an ASCII-only name first. Windows PowerShell 5.1
 * reads a .ps1 without a BOM in the system ANSI code page (CP949 on Korean Windows, for
 * example), which breaks non-ASCII paths. The script is also written with a UTF-8 BOM,
 * so a non-ASCII user folder in %TEMP% still works.
 */
export async function printImage(imagePath: string, opts: PrintOptions = {}): Promise<PrintResult> {
  if (process.platform !== 'win32') {
    return { success: false, output: '', failureReason: 'not-windows' }
  }

  const tmpDir = opts.tmpDir || DEFAULT_TMP_DIR
  const copies = clampCopies(opts.copies ?? 1, opts.maxCopies ?? 30)
  const fit: Fit = opts.fit === 'contain' ? 'contain' : 'cover'
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const ext = /^\.(jpe?g|png|bmp)$/i.test(extname(imagePath)) ? extname(imagePath).toLowerCase() : '.jpg'
  const imgCopy = join(tmpDir, `img_${stamp}${ext}`)
  const psPath = join(tmpDir, `print_${stamp}.ps1`)

  try {
    fs.mkdirSync(tmpDir, { recursive: true })
    fs.copyFileSync(imagePath, imgCopy)
    const script = buildPrintScript(imgCopy, opts.printerName || '', copies, fit, opts.documentName)
    fs.writeFileSync(psPath, '﻿' + script, 'utf-8')

    const res = await runPowerShellFile(psPath, opts.timeoutMs ?? 120000)
    return res.ok
      ? { success: true, output: res.out }
      : { success: false, output: res.out, failureReason: res.out.split(/\r?\n/).pop() || 'powershell-failed' }
  } catch (e: any) {
    return { success: false, output: '', failureReason: String(e?.message || e) }
  } finally {
    // Document.Print() is synchronous: once PowerShell exits, the job is already in the spooler.
    for (const f of [psPath, imgCopy]) {
      try { fs.unlinkSync(f) } catch { /* ignore */ }
    }
  }
}

// ── Printer health check ─────────────────────────────────────────────────────

export interface PrinterCheckOptions {
  /** Regex (PowerShell -match) for the printer queue name. Default 'DS-?RX1'. */
  queuePattern?: string
  /** Regex for the PnP device FriendlyName. Default: queuePattern + '|DNP'. */
  devicePattern?: string
  /** A job older than this counts as stuck. Default 600 s. */
  stuckAfterSec?: number
  timeoutMs?: number
}

export interface PrinterCheckResult {
  /** true = ready, false = problem, null = couldn't tell (query failed or timed out) */
  ok: boolean | null
  reason: string
  detail?: {
    devicePresent: boolean
    deviceStatus: string
    queueFound: boolean
    workOffline: boolean
    printerStatus: string
    errorState: number
    jobCount: number
    stuckJobs: number
    stuckStatus: string
  }
}

export function buildPrinterCheckScript(opts: PrinterCheckOptions = {}): string {
  const queue = opts.queuePattern || 'DS-?RX1'
  const device = opts.devicePattern || `${queue}|DNP`
  const stuckAfter = Math.max(1, Math.round(opts.stuckAfterSec ?? 600))
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    `$dev = Get-PnpDevice -PresentOnly | Where-Object { $_.FriendlyName -match ${psQuote(device)} } | Select-Object -First 1`,
    `$prn = Get-Printer | Where-Object { $_.Name -match ${psQuote(queue)} } | Select-Object -First 1`,
    `$wmi = Get-CimInstance Win32_Printer | Where-Object { $_.Name -match ${psQuote(queue)} } | Select-Object -First 1`,
    // Don't hardcode the queue name. A driver reinstall can rename it to 'DS-RX1 (Copy 1)'.
    `$jobs = @(); foreach ($q in @(Get-Printer | Where-Object { $_.Name -match ${psQuote(queue)} })) { $jobs += @(Get-PrintJob -PrinterName $q.Name) }`,
    '$now = Get-Date',
    `$stuck = @($jobs | Where-Object { ("$($_.JobStatus)" -match 'Error|PaperOut|Offline|Blocked') -or (($now - $_.SubmittedTime).TotalSeconds -gt ${stuckAfter}) })`,
    '[pscustomobject]@{' +
      ' devicePresent=[bool]$dev;' +
      " deviceStatus=$(if($dev){\"$($dev.Status)\"}else{'ABSENT'});" +
      ' queueFound=[bool]$prn;' +
      ' workOffline=$(if($prn){[bool]$prn.WorkOffline}else{$true});' +
      " printerStatus=$(if($prn){\"$($prn.PrinterStatus)\"}else{'NONE'});" +
      ' errorState=$(if($wmi){[int]$wmi.DetectedErrorState}else{-1});' +
      ' jobCount=@($jobs).Count;' +
      ' stuckJobs=@($stuck).Count;' +
      " stuckStatus=$(if(@($stuck).Count -gt 0){\"$(@($stuck)[0].JobStatus)\"}else{''})" +
      ' } | ConvertTo-Json -Compress'
  ].join('; ')
}

/**
 * Check whether the printer is actually there and working.
 *
 * Windows keeps reporting a printer as ready after you turn it off, because the queue is just
 * a software object. So this looks at three things: is the USB device enumerated (PnP), is the
 * queue offline or in error, and are there jobs stuck in the spooler.
 *
 * DetectedErrorState (WMI) is returned in `detail` but not used for the verdict. The DNP driver
 * doesn't always update it, and it can keep saying "out of paper" after you change the roll.
 */
export function checkPrinter(opts: PrinterCheckOptions = {}): Promise<PrinterCheckResult> {
  if (process.platform !== 'win32') return Promise.resolve({ ok: null, reason: 'not-windows' })

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', buildPrinterCheckScript(opts)],
      { timeout: opts.timeoutMs ?? 15000, windowsHide: true },
      (err, stdout) => {
        // If the query itself fails, answer "don't know" instead of false.
        // Otherwise a slow PowerShell start right after boot looks like a dead printer.
        if (err) return resolve({ ok: null, reason: 'query-failed' })
        try {
          const r = JSON.parse(String(stdout).trim())
          const ok =
            r.devicePresent === true &&
            r.workOffline !== true &&
            r.printerStatus !== 'Offline' &&
            r.printerStatus !== 'Error' &&
            !(r.stuckJobs > 0)

          let reason = ''
          if (!r.devicePresent) reason = 'Printer is off or the USB cable is unplugged'
          else if (r.workOffline) reason = 'Printer queue is offline'
          else if (r.printerStatus === 'Error') reason = 'Printer error (check paper and ribbon)'
          else if (r.stuckJobs > 0) reason = `Print job stuck (${r.stuckStatus || 'waiting too long'})`
          else if (!r.queueFound) reason = 'Printer driver/queue not found'

          resolve({ ok, reason, detail: r })
        } catch {
          resolve({ ok: null, reason: 'parse-failed' })
        }
      }
    )
  })
}
