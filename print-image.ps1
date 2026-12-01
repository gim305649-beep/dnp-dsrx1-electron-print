<#
  Print an image edge-to-edge using the page size the printer driver reports (PageBounds).
  Same logic as src/print.ts, for use without Node/Electron.

  Example:
    powershell -ExecutionPolicy Bypass -File .\print-image.ps1 -ImagePath C:\photos\sheet.jpg -PrinterName "DS-RX1" -Copies 2
#>
param(
  [Parameter(Mandatory = $true)][string]$ImagePath,
  [string]$PrinterName = '',
  [ValidateRange(1, 30)][int]$Copies = 1,
  [ValidateSet('cover', 'contain')][string]$Fit = 'cover'
)

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'

$img = [System.Drawing.Image]::FromFile((Resolve-Path $ImagePath).Path)
$doc = New-Object System.Drawing.Printing.PrintDocument
if ($PrinterName -ne '') { $doc.PrinterSettings.PrinterName = $PrinterName }
if (-not $doc.PrinterSettings.IsValid) { Write-Output ('PRINT_ERR invalid printer: ' + $PrinterName); $img.Dispose(); exit 2 }
$doc.DocumentName = 'Photo print'
$doc.OriginAtMargins = $false
$doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins -ArgumentList 0,0,0,0

# Rotate automatically when the paper and the photo have different orientation
$paper = $doc.DefaultPageSettings.PaperSize
$paperPortrait = ($paper.Height -ge $paper.Width)
$imgPortrait = ($img.Height -ge $img.Width)
$doc.DefaultPageSettings.Landscape = ($imgPortrait -ne $paperPortrait)
$doc.PrinterSettings.Copies = $Copies

Write-Output ('PRINT_INFO paper=' + $paper.PaperName + ' ' + $paper.Width + 'x' + $paper.Height + ' img=' + $img.Width + 'x' + $img.Height + ' landscape=' + $doc.DefaultPageSettings.Landscape + ' copies=' + $Copies)

$handler = {
  param($sender, $e)
  $b = $e.PageBounds
  $sx = $b.Width / $img.Width
  $sy = $b.Height / $img.Height
  if ($Fit -eq 'cover') { $s = [Math]::Max($sx, $sy) } else { $s = [Math]::Min($sx, $sy) }
  $w = $img.Width * $s
  $h = $img.Height * $s
  $x = $b.X + ($b.Width - $w) / 2
  $y = $b.Y + ($b.Height - $h) / 2
  $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $e.Graphics.FillRectangle([System.Drawing.Brushes]::Black, $b)
  $e.Graphics.DrawImage($img, $x, $y, $w, $h)
  $e.HasMorePages = $false
}
$doc.add_PrintPage($handler)
try {
  $doc.Print()
} finally {
  $doc.Dispose()
  $img.Dispose()
}
Write-Output 'PRINT_OK'
