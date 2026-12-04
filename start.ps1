<#
.SYNOPSIS
Fast-live-Translate 环境初始化与启动脚本。
#>
param(
    [switch]$InitOnly,
    [switch]$Dev,
    [switch]$Rebuild,
    [switch]$ForceReinstall
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $ProjectRoot "backend"
$DesktopDir = Join-Path $ProjectRoot "desktop"
$VenvDir = Join-Path $BackendDir ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$BackendHost = if ($env:FLT_BACKEND_HOST) { $env:FLT_BACKEND_HOST } else { "127.0.0.1" }
$BackendPort = if ($env:FLT_BACKEND_PORT) { $env:FLT_BACKEND_PORT } else { "18765" }

<#
.DESCRIPTION
检查指定命令行工具是否存在于系统 PATH 中。
参数:
  CommandName - 待检查的命令名称。
  InstallHint - 缺失时向用户输出的安装提示信息。
预期行为: 命令存在时正常返回，缺失时输出提示并抛出异常终止流程。
#>
function Assert-CommandExists {
    param(
        [Parameter(Mandatory = $true)][string]$CommandName,
        [Parameter(Mandatory = $true)][string]$InstallHint
    )
    if (-not (Get-Command $CommandName -ErrorAction SilentlyContinue)) {
        throw "未检测到命令 '$CommandName'。$InstallHint"
    }
}

<#
.DESCRIPTION
解析系统中可用的 Python 3.13+ 解释器路径或启动参数。
预期行为: 返回包含 Executable 与 PrefixArgs 的哈希表；若未找到 3.13 以上版本则抛出异常。
#>
function Resolve-Python313Command {
    if (Get-Command "py" -ErrorAction SilentlyContinue) {
        $verOut = & py -3.13 -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null
        if ($LASTEXITCODE -eq 0 -and $verOut -match "^3\.1[3-9]") {
            return @{ Executable = "py"; PrefixArgs = @("-3.13") }
        }
    }
    if (Get-Command "python" -ErrorAction SilentlyContinue) {
        $verOut = & python -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null
        if ($LASTEXITCODE -eq 0 -and $verOut -match "^3\.1[3-9]") {
            return @{ Executable = "python"; PrefixArgs = @() }
        }
    }
    throw "未检测到 Python 3.13 或更高版本，请先安装 Python 3.13。"
}

<#
.DESCRIPTION
初始化项目 .env 文件及运行时数据目录，并检查 Gemini API 密钥配置状态。
预期行为: 若 .env 不存在则从 .env.example 复制生成；确保 data 子目录存在；未配置密钥时输出非阻塞提示。
#>
function Initialize-EnvAndDirs {
    $envFile = Join-Path $ProjectRoot ".env"
    $envExample = Join-Path $ProjectRoot ".env.example"

    if (-not (Test-Path $envFile)) {
        if (Test-Path $envExample) {
            Copy-Item -Path $envExample -Destination $envFile -Force
            Write-Host "[初始化] 已根据 .env.example 生成 .env 配置文件。"
        } else {
            Set-Content -Path $envFile -Value "GEMINI_API_KEY=" -Encoding UTF8
            Write-Host "[初始化] 已创建空 .env 配置文件。"
        }
    }

    $dataSubDirs = @(
        (Join-Path $ProjectRoot "data"),
        (Join-Path $ProjectRoot "data\transcripts"),
        (Join-Path $ProjectRoot "data\glossaries"),
        (Join-Path $ProjectRoot "data\state")
    )
    foreach ($dir in $dataSubDirs) {
        if (-not (Test-Path $dir)) {
            New-Item -ItemType Directory -Path $dir -Force | Out-Null
        }
    }

    $envContent = Get-Content -Path $envFile -Raw -ErrorAction SilentlyContinue
    $hasFileKey = $envContent -match "(?m)^GEMINI_API_KEY=\S+"
    $hasProcessKey = -not [string]::IsNullOrWhiteSpace($env:GEMINI_API_KEY)
    if (-not $hasFileKey -and -not $hasProcessKey) {
        Write-Host "[提示] 尚未检测到 GEMINI_API_KEY，启动后可在界面右上角「引擎配置」中填写，或直接写入 .env 文件。" -ForegroundColor Yellow
    }
}

<#
.DESCRIPTION
初始化 Python 3.13 虚拟环境并校验或安装后端依赖包。
参数:
  Reinstall - 为 true 时强制重新执行 pip 安装依赖。
预期行为: 创建 backend/.venv（如不存在），校验核心模块可用性并在缺失时自动安装。
#>
function Initialize-PythonBackend {
    param([bool]$Reinstall = $false)

    $pyCmd = Resolve-Python313Command
    if (-not (Test-Path $VenvPython)) {
        Write-Host "[初始化] 正在创建 Python 3.13 虚拟环境 (backend/.venv)..."
        $createArgs = @($pyCmd.PrefixArgs + @("-m", "venv", $VenvDir))
        & $pyCmd.Executable @createArgs
        if ($LASTEXITCODE -ne 0) {
            throw "创建 Python 虚拟环境失败。"
        }
    }

    $needInstall = $Reinstall
    if (-not $needInstall) {
        & $VenvPython -c "import google.genai, fastapi, uvicorn, pyaudiowpatch, win32gui" 2>$null
        if ($LASTEXITCODE -ne 0) {
            $needInstall = $true
        }
    }

    if ($needInstall) {
        Write-Host "[初始化] 正在安装 Python 后端依赖..."
        & $VenvPython -m pip install --prefer-binary -e "$BackendDir[dev]"
        if ($LASTEXITCODE -ne 0) {
            throw "安装 Python 后端依赖失败。"
        }
    } else {
        Write-Host "[检查] Python 后端虚拟环境与核心依赖已就绪。"
    }
}

<#
.DESCRIPTION
初始化桌面端 Node.js 依赖并确保 Electron 可执行二进制文件存在。
参数:
  Reinstall - 为 true 时强制重新执行 pnpm install。
预期行为: 缺失 node_modules 时安装依赖；若 electron.exe 缺失则自动运行 install.js 完成下载。
#>
function Initialize-DesktopClient {
    param([bool]$Reinstall = $false)

    Assert-CommandExists -CommandName "node" -InstallHint "请先安装 Node.js 20 或更高版本。"
    Assert-CommandExists -CommandName "pnpm" -InstallHint "请先安装 pnpm（npm install -g pnpm）。"

    $nodeModulesDir = Join-Path $DesktopDir "node_modules"
    if ($Reinstall -or -not (Test-Path $nodeModulesDir)) {
        Write-Host "[初始化] 正在安装桌面端 pnpm 依赖..."
        & pnpm --dir $DesktopDir install
        if ($LASTEXITCODE -ne 0) {
            throw "安装桌面端 pnpm 依赖失败。"
        }
    } else {
        Write-Host "[检查] 桌面端 node_modules 已存在。"
    }

    $electronBinary = Join-Path $DesktopDir "node_modules\.pnpm\electron@35.0.0\node_modules\electron\dist\electron.exe"
    if (-not (Test-Path $electronBinary)) {
        $installScripts = Get-ChildItem -Path (Join-Path $DesktopDir "node_modules\.pnpm") -Filter "install.js" -Recurse -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -like "*\electron\install.js" }
        if ($installScripts) {
            Write-Host "[初始化] 检测到 Electron 二进制缺失，正在执行后置安装脚本..."
            & node $installScripts[0].FullName
            if ($LASTEXITCODE -ne 0) {
                throw "下载 Electron 二进制文件失败。"
            }
        }
    }
}

<#
.DESCRIPTION
构建桌面端前端静态资源与 Electron 主进程编译产物。
参数:
  ForceBuild - 为 true 时无论产物是否存在均执行重新构建。
预期行为: 当 dist/index.html 或 dist-electron/main.js 缺失或指定强制构建时完成编译。
#>
function Build-DesktopArtifacts {
    param([bool]$ForceBuild = $false)

    $distIndex = Join-Path $DesktopDir "dist\index.html"
    $distMain = Join-Path $DesktopDir "dist-electron\main.js"
    $viteBin = Join-Path $DesktopDir "node_modules\.bin\vite.cmd"
    $tscBin = Join-Path $DesktopDir "node_modules\.bin\tsc.cmd"

    if ($ForceBuild -or -not (Test-Path $distIndex) -or -not (Test-Path $distMain)) {
        Write-Host "[构建] 正在编译桌面端前端与 Electron 主进程..."
        Push-Location $DesktopDir
        try {
            & $viteBin build
            if ($LASTEXITCODE -ne 0) {
                throw "前端 Vite 构建失败。"
            }
            & $tscBin -p tsconfig.electron.json
            if ($LASTEXITCODE -ne 0) {
                throw "Electron 主进程 TypeScript 编译失败。"
            }
        } finally {
            Pop-Location
        }
    } else {
        Write-Host "[检查] 桌面端构建产物已就绪。"
    }
}

<#
.DESCRIPTION
轮询等待本地 Python 后端健康检查接口返回成功状态。
参数:
  TimeoutSec - 最大等待超时秒数，默认 15 秒。
预期行为: 后端就绪时返回 $true，超时未响应则返回 $false。
#>
function Wait-BackendHealth {
    param([int]$TimeoutSec = 15)

    $healthUrl = "http://${BackendHost}:${BackendPort}/api/health"
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        try {
            $resp = Invoke-WebRequest -Uri $healthUrl -Method Get -TimeoutSec 2 -UseBasicParsing
            if ($resp.StatusCode -eq 200) {
                return $true
            }
        } catch {
            Start-Sleep -Milliseconds 300
        }
    }
    return $false
}

<#
.DESCRIPTION
按开发模式或标准桌面模式启动 Fast-live-Translate 应用。
参数:
  UseDevMode - 为 true 时启动 Vite 热更新与后端并行开发会话。
预期行为: 标准模式下先确保后端健康运行，再前台拉起 Electron 并在关闭后回收本次拉起的后端进程。
#>
function Start-FastLiveTranslate {
    param([bool]$UseDevMode = $false)

    if ($UseDevMode) {
        Write-Host "[启动] 正在启动前后端开发模式..."
        & pnpm --dir $DesktopDir run dev
        return
    }

    $startedBackend = $null
    $alreadyRunning = Wait-BackendHealth -TimeoutSec 1

    try {
        if (-not $alreadyRunning) {
            Write-Host "[启动] 正在启动 Python 实时听译后端..."
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = $VenvPython
            $psi.Arguments = "-m flt_backend.main"
            $psi.WorkingDirectory = $ProjectRoot
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $psi.EnvironmentVariables["FLT_PROJECT_ROOT"] = $ProjectRoot
            $psi.EnvironmentVariables["FLT_BACKEND_HOST"] = $BackendHost
            $psi.EnvironmentVariables["FLT_BACKEND_PORT"] = $BackendPort
            $startedBackend = [System.Diagnostics.Process]::Start($psi)

            if (-not (Wait-BackendHealth -TimeoutSec 15)) {
                throw "Python 后端服务启动超时，未能通过健康检查。"
            }
        } else {
            Write-Host "[启动] 检测到本地后端已在运行，直接复用现有服务。"
        }

        Write-Host "[启动] 正在启动 Fast-live-Translate 桌面客户端..."
        $electronExe = Join-Path $DesktopDir "node_modules\.pnpm\electron@35.0.0\node_modules\electron\dist\electron.exe"
        if (-not (Test-Path $electronExe)) {
            $electronCmd = Join-Path $DesktopDir "node_modules\.bin\electron.cmd"
            $env:FLT_USE_DIST = "1"
            & $electronCmd $DesktopDir
        } else {
            $env:FLT_USE_DIST = "1"
            $proc = Start-Process -FilePath $electronExe -ArgumentList "`"$DesktopDir`"" -WorkingDirectory $DesktopDir -PassThru
            $proc.WaitForExit()
        }
    } finally {
        Remove-Item Env:FLT_USE_DIST -ErrorAction SilentlyContinue
        if ($startedBackend -and -not $startedBackend.HasExited) {
            Write-Host "[清理] 正在关闭本地后端服务进程..."
            $startedBackend.Kill()
            $startedBackend.WaitForExit(3000) | Out-Null
        }
    }
}

Write-Host "=== Fast-live-Translate 初始化与启动 ==="
Initialize-EnvAndDirs
Initialize-PythonBackend -Reinstall:$ForceReinstall.IsPresent
Initialize-DesktopClient -Reinstall:$ForceReinstall.IsPresent
if (-not $Dev) {
    Build-DesktopArtifacts -ForceBuild:$Rebuild.IsPresent
}

if ($InitOnly) {
    Write-Host "[完成] 环境初始化与构建检查已完成（-InitOnly）。"
    exit 0
}

Start-FastLiveTranslate -UseDevMode:$Dev.IsPresent
