# dnp-dsrx1-electron-print

Silent, edge-to-edge photo printing from an Electron app on Windows. I wrote this for the DNP DS-RX1 dye-sub printer in my photo booth kiosks, but nothing in it is DNP-only, so it should work with other Windows photo printers too.

It's pulled out of the kiosk app that runs our two booths at festivals and private events in Houston.

## Why not just `webContents.print()`?

I started there. Electron's silent print goes through Chromium's print pipeline, which adds its own scaling and margins, and the DS-RX1 driver has an overscan area on top of that. The prints came out bigger than the file and the edges got cut off. In my case it was about 13% wider and 4% taller than what I sent.

I couldn't find anything written about this, so I ended up skipping Chromium completely: a small PowerShell script loads the image with .NET `System.Drawing` and draws it straight onto `PrintPageEventArgs.PageBounds`, which is the real page size the driver reports. No CSS, no viewport, no scale factor.

## What's in here

| File | What it does |
| --- | --- |
| `src/print.ts` | `printImage()` prints a file through PowerShell + System.Drawing. `checkPrinter()` tells you if the printer is really there. |
| `src/electron-fallback.ts` | `printWithElectron()` for when the PowerShell path fails. |
| `scripts/print-image.ps1` | Same print logic as a standalone script, no Node needed. |
| `scripts/printer-status.ps1` | Same status check as a standalone script, prints JSON. |
| `examples/main-ipc.ts` | How I wire it into the Electron main process. |

## Usage

Copy `src/` into your Electron main process code (it's two files, I didn't publish it to npm).

```ts
import { printImage, checkPrinter } from './print'
import { printWithElectron } from './electron-fallback'

const status = await checkPrinter({ queuePattern: 'DS-?RX1' })
if (status.ok === false) console.log(status.reason)

const res = await printImage('C:\\photos\\sheet.jpg', {
  printerName: 'DS-RX1',   // '' = default printer
  copies: 2,
  fit: 'cover'             // 'cover' fills the paper, 'contain' keeps the whole image
})
if (!res.success) await printWithElectron('C:\\photos\\sheet.jpg', { printerName: 'DS-RX1', copies: 2 })
```

Without Electron:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\print-image.ps1 -ImagePath C:\photos\sheet.jpg -PrinterName "DS-RX1" -Copies 2
powershell -ExecutionPolicy Bypass -File .\scripts\printer-status.ps1
```

## Things that cost me time

- **Windows says the printer is "ready" when it's switched off.** The print queue is a software object and doesn't notice the USB device is gone until you actually print. `checkPrinter()` checks whether the device is enumerated in PnP, whether the queue is offline, and whether jobs are stuck in the spooler.
- **Don't trust `DetectedErrorState` from the DNP driver.** It sometimes keeps saying "out of paper" after you've already changed the roll. Spooler job status is more reliable. It's still returned in `detail` if you want to log it.
- **Don't hardcode the queue name.** Reinstalling the driver can create `DS-RX1 (Copy 1)`, and then printing goes to the new queue while your status check watches the old one. Match with a regex.
- **Give jobs time before calling them stuck.** The DS-RX1 takes roughly 15 to 20 seconds per sheet, so a busy queue can sit for minutes. I use 600 seconds. With 180 it kept flagging normal queues as broken.
- **Non-ASCII paths break in PowerShell 5.1.** A `.ps1` without a BOM is read in the system ANSI code page (CP949 on Korean Windows). The script gets written with a UTF-8 BOM, and the image is copied to a temp file with an ASCII name first.
- **Clamp the copy count in the main process.** A bad value from the UI either turns into NaN and crashes the print, or prints that many sheets. One roll is 700 prints.
- **Keep important stuff away from the edges of your templates.** With `cover` the edges get trimmed a little.

## Tested with

DNP DS-RX1HS, Windows PowerShell 5.1, Electron 39.

## License

MIT
