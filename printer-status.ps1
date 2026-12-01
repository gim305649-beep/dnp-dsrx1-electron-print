<#
  Check whether a printer is really connected and working, as JSON.
  Windows says "ready" even when the printer is switched off, so this also checks
  the USB device (PnP) and stuck jobs in the spooler. Same logic as checkPrinter() in src/print.ts.

  Example:
    powershell -ExecutionPolicy Bypass -File .\printer-status.ps1
    powershell -ExecutionPolicy Bypass -File .\printer-status.ps1 -QueuePattern 'DS-?620' -StuckAfterSec 300
#>
param(
  [string]$QueuePattern = 'DS-?RX1',
  [string]$DevicePattern = '',
  [int]$StuckAfterSec = 600
)

$ErrorActionPreference = 'SilentlyContinue'
if ($DevicePattern -eq '') { $DevicePattern = "$QueuePattern|DNP" }

$dev = Get-PnpDevice -PresentOnly | Where-Object { $_.FriendlyName -match $DevicePattern } | Select-Object -First 1
$prn = Get-Printer | Where-Object { $_.Name -match $QueuePattern } | Select-Object -First 1
$wmi = Get-CimInstance Win32_Printer | Where-Object { $_.Name -match $QueuePattern } | Select-Object -First 1

# Collect jobs from every matching queue (a driver reinstall can create 'DS-RX1 (Copy 1)')
$jobs = @()
foreach ($q in @(Get-Printer | Where-Object { $_.Name -match $QueuePattern })) { $jobs += @(Get-PrintJob -PrinterName $q.Name) }

$now = Get-Date
$stuck = @($jobs | Where-Object { ("$($_.JobStatus)" -match 'Error|PaperOut|Offline|Blocked') -or (($now - $_.SubmittedTime).TotalSeconds -gt $StuckAfterSec) })

[pscustomobject]@{
  devicePresent = [bool]$dev
  deviceStatus  = $(if ($dev) { "$($dev.Status)" } else { 'ABSENT' })
  queueFound    = [bool]$prn
  workOffline   = $(if ($prn) { [bool]$prn.WorkOffline } else { $true })
  printerStatus = $(if ($prn) { "$($prn.PrinterStatus)" } else { 'NONE' })
  errorState    = $(if ($wmi) { [int]$wmi.DetectedErrorState } else { -1 })
  jobCount      = @($jobs).Count
  stuckJobs     = @($stuck).Count
  stuckStatus   = $(if (@($stuck).Count -gt 0) { "$(@($stuck)[0].JobStatus)" } else { '' })
} | ConvertTo-Json -Compress
