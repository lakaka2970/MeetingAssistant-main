# MeetingAssistant 快捷方式安装 / 卸载（开发版一键启动）
#
# 用法（在项目根目录或任意位置）：
#   powershell -ExecutionPolicy Bypass -File tools\install-shortcut.ps1
#       → 桌面 + 开始菜单各建一个
#   ... -Desktop          只建桌面
#   ... -StartMenu        只建开始菜单（MeetingAssistant 分组下）
#   ... -Remove           删除已建的快捷方式
#
# 快捷方式指向 start.bat：它会自检环境、构建、然后用分离方式启动应用，
# 启动成功后那个黑窗口会自动关闭（见 tools\start-check.ps1）。
#
# 固定到"开始"屏幕：建好后在开始菜单里右键该快捷方式 →"固定到开始"。

[CmdletBinding()]
param(
  [switch]$Desktop,
  [switch]$StartMenu,
  [switch]$Remove,
  [string]$Name = 'MeetingAssistant'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$target = Join-Path $repoRoot 'start.bat'
$icon = Join-Path $repoRoot 'build\icon.ico'

if (-not (Test-Path $target)) { Write-Host "找不到 start.bat：$target"; exit 1 }
if (-not (Test-Path $icon)) { Write-Host "找不到图标：$icon"; exit 1 }

# 默认两个都建；显式给了一个就只建那一个
if (-not ($Desktop -or $StartMenu)) { $Desktop = $true; $StartMenu = $true }

$shell = New-Object -ComObject WScript.Shell
$dirs = @()
if ($Desktop) { $dirs += [Environment]::GetFolderPath('Desktop') }
if ($StartMenu) { $dirs += (Join-Path ([Environment]::GetFolderPath('Programs')) 'MeetingAssistant') }

foreach ($dir in $dirs) {
  $lnk = Join-Path $dir "$Name.lnk"

  if ($Remove) {
    if (Test-Path $lnk) { Remove-Item $lnk -Force; Write-Host "已删除：$lnk" }
    else { Write-Host "不存在，跳过：$lnk" }
    continue
  }

  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }

  $sc = $shell.CreateShortcut($lnk)
  $sc.TargetPath = $target
  $sc.WorkingDirectory = $repoRoot
  $sc.IconLocation = "$icon,0"
  $sc.Description = 'MeetingAssistant 会议助手'
  $sc.Save()

  # 读回来核对：写进 .lnk 的东西必须真的生效，而不是"看起来创建了"
  $check = $shell.CreateShortcut($lnk)
  Write-Host "已创建：$lnk"
  Write-Host "  目标：$($check.TargetPath)"
  Write-Host "  工作目录：$($check.WorkingDirectory)"
  Write-Host "  图标：$($check.IconLocation)"
}

if (-not $Remove) {
  Write-Host ''
  Write-Host '提示：想固定到开始屏幕，在开始菜单里右键它 →「固定到开始」。'
}
