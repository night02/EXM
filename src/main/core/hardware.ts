import type { HardwareInfo, SensorInfo } from '../../../shared/types'
import { runPowerShell } from './executor'

const infoScript = `
$ErrorActionPreference = 'SilentlyContinue'
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$gpus = @(Get-CimInstance Win32_VideoController | Where-Object { $_.Name } | ForEach-Object { $_.Name }) | Select-Object -Unique
$cs = Get-CimInstance Win32_ComputerSystem | Select-Object -First 1
$mb = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
$bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1
$disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
  [pscustomobject]@{
    name = $_.DeviceID
    sizeGb = [math]::Round($_.Size / 1GB, 1)
    freeGb = [math]::Round($_.FreeSpace / 1GB, 1)
  }
})
$nics = @(Get-CimInstance Win32_NetworkAdapter | Where-Object { $_.NetEnabled -eq $true -and $_.MACAddress } | ForEach-Object {
  [pscustomobject]@{
    name = $_.NetConnectionID
    mac = $_.MACAddress
    speed = if ($_.Speed) { [math]::Round($_.Speed / 1MB, 0).ToString() + ' Mbps' } else { 'N/A' }
  }
})
[pscustomobject]@{
  cpu = if ($cpu) { $cpu.Name.Trim() } else { 'Desconhecido' }
  cpuCores = if ($cpu) { [int]$cpu.NumberOfCores } else { 0 }
  gpu = @($gpus)
  ramGb = if ($cs) { [math]::Round($cs.TotalPhysicalMemory / 1GB, 1) } else { 0 }
  motherboard = if ($mb) { ($mb.Manufacturer + ' ' + $mb.Product).Trim() } else { 'Desconhecida' }
  bios = if ($bios) { ($bios.Manufacturer + ' ' + $bios.SMBIOSBIOSVersion).Trim() } else { 'Desconhecida' }
  os = if ($os) { ($os.Caption + ' ' + $os.Version).Trim() } else { 'Desconhecido' }
  disks = @($disks)
  network = @($nics)
} | ConvertTo-Json -Depth 5 -Compress
`

const sensorScript = `
$ErrorActionPreference = 'SilentlyContinue'
$source = 'WMI'
$hwmon = @()
foreach ($ns in @('root\\LibreHardwareMonitor', 'root\\OpenHardwareMonitor')) {
  try {
    $found = @(Get-CimInstance -Namespace $ns -ClassName Sensor -ErrorAction Stop | ForEach-Object {
      $parent = ''
      if ($_.Parent) { $parent = [string]$_.Parent.Name }
      [pscustomobject]@{
        name = ([string]$_.Name) + ' ' + $parent
        type = [string]$_.SensorType
        value = [double]$_.Value
      }
    })
    if ($found.Count -gt 0) {
      $hwmon += $found
      if ($source -eq 'WMI') {
        $source = if ($ns -like '*Libre*') { 'LibreHardwareMonitor' } else { 'OpenHardwareMonitor' }
      }
    }
  } catch {}
}
function Find-Sensor([string[]]$patterns, [string]$type) {
  foreach ($s in $hwmon) {
    if ($s.type -ne $type) { continue }
    foreach ($p in $patterns) {
      if ($s.name -match $p) { return [double]$s.value }
    }
  }
  return $null
}
$cpuTemp = Find-Sensor @('CPU Package', 'CPU Core', 'CPU \\(TjMax\\)', 'CPU Total') 'Temperature'
$gpuTemp = Find-Sensor @('GPU Core', 'GPU Temperature', 'Hot Spot') 'Temperature'
$cpuLoad = Find-Sensor @('CPU Total', 'CPU Package') 'Load'
$gpuLoad = Find-Sensor @('GPU Core', 'GPU Utilization') 'Load'
$cpuFan = Find-Sensor @('CPU Fan', 'Fan #1', 'System Fan') 'Fan'
$gpuFan = Find-Sensor @('GPU Fan') 'Fan'

if ($null -eq $cpuLoad) {
  try {
    $cpuLoad = [math]::Round((Get-Counter '\\Processor(_Total)\\% Processor Time' -SampleInterval 1 -MaxSamples 1).CounterSamples[0].CookedValue, 1)
  } catch {}
}
$os = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1
$ramUsed = $null
if ($os) { $ramUsed = [math]::Round(($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / 1MB, 1) }
if ($null -eq $cpuTemp) {
  try {
    $t = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature | Select-Object -First 1
    if ($t) { $cpuTemp = [math]::Round($t.CurrentTemperature / 10 - 273.15, 1) }
  } catch {}
}
if ($null -eq $gpuTemp) {
  try {
    $nv = & nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits 2>$null
    if ($nv) {
      $gpuTemp = [double](($nv -split '\\r?\\n')[0].Trim())
      if ($source -eq 'WMI') { $source = 'WMI + nvidia-smi' }
    }
  } catch {}
}
if ($null -eq $gpuLoad) {
  try {
    $nv = & nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits 2>$null
    if ($nv) { $gpuLoad = [double](($nv -split '\\r?\\n')[0].Trim()) }
  } catch {}
}
[pscustomobject]@{
  source = $source
  cpuTemp = $cpuTemp
  gpuTemp = $gpuTemp
  cpuLoad = $cpuLoad
  ramUsedGb = $ramUsed
  cpuFan = $cpuFan
  gpuFan = $gpuFan
  gpuLoad = $gpuLoad
} | ConvertTo-Json -Compress
`

function parse<T>(raw: string, fallback: T): T {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return fallback
  try {
    return JSON.parse(raw.slice(start, end + 1)) as T
  } catch {
    return fallback
  }
}

/** Dados estaticos: uma consulta por sessao, com TTL longo para consultas posteriores. */
const HARDWARE_TTL_MS = 5 * 60 * 1000
let cachedHardware: HardwareInfo | null = null
let hardwareAt = 0
let pendingHardware: Promise<HardwareInfo> | null = null

export function getHardwareInfo(): Promise<HardwareInfo> {
  if (cachedHardware && Date.now() - hardwareAt < HARDWARE_TTL_MS) {
    return Promise.resolve(cachedHardware)
  }
  if (pendingHardware) return pendingHardware
  pendingHardware = (async () => {
    const result = await runPowerShell(infoScript, 30000)
    cachedHardware = parse<HardwareInfo>(result.success ? result.stdout : '', {
      cpu: 'Desconhecido', cpuCores: 0, gpu: [], ramGb: 0,
      motherboard: 'Desconhecida', bios: 'Desconhecida', os: 'Desconhecido',
      disks: [], network: []
    })
    hardwareAt = Date.now()
    return cachedHardware
  })().finally(() => { pendingHardware = null })
  return pendingHardware
}

/** Sensores: TTL curto evita consultas duplicadas entre aba, overlay e alertas. */
const SENSOR_TTL_MS = 2000
let cachedSensors: SensorInfo | null = null
let sensorsAt = 0
let pendingSensors: Promise<SensorInfo> | null = null

export function getSensors(): Promise<SensorInfo> {
  if (cachedSensors && Date.now() - sensorsAt < SENSOR_TTL_MS) {
    return Promise.resolve(cachedSensors)
  }
  if (pendingSensors) return pendingSensors
  pendingSensors = (async () => {
    const result = await runPowerShell(sensorScript, 30000)
    cachedSensors = parse<SensorInfo>(result.success ? result.stdout : '', {
      source: 'indisponível', cpuTemp: null, gpuTemp: null, cpuLoad: null,
      ramUsedGb: null, cpuFan: null, gpuFan: null, gpuLoad: null
    })
    sensorsAt = Date.now()
    return cachedSensors
  })().finally(() => { pendingSensors = null })
  return pendingSensors
}
