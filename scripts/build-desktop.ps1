$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$tmp = Join-Path $root '.tmp'
$out = Join-Path $root 'dist\Rooms'
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$version = & $node -p 'process.version'
$arch = & $node -p 'process.arch'
if ($version -notmatch '^v(\d+)\.\d+\.\d+$' -or [int]$Matches[1] -lt 24 -or $arch -ne 'x64') {
    throw '构建需要 Windows x64 版本的 Node.js 24 或更高版本。'
}
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression.FileSystem
New-Item -ItemType Directory -Path $tmp, "$out\runtime", "$out\src", "$out\web" -Force | Out-Null
$env:TEMP = $env:TMP = $tmp
$license = "$tmp\node-$version-LICENSE"
if (!(Test-Path -LiteralPath $license)) {
    & curl.exe --fail --silent --show-error --max-time 30 "https://raw.githubusercontent.com/nodejs/node/$version/LICENSE" -o "$license.download"
    if ($LASTEXITCODE -ne 0) { throw "无法下载 Node.js $version 的许可证。" }
    Move-Item -LiteralPath "$license.download" -Destination $license -Force
}
if (!(Select-String -LiteralPath $license -Pattern 'Copyright Node.js contributors' -Quiet)) { throw 'Node.js 许可证内容异常。' }

function New-RoomsIcon([string]$path) {
    $bitmap = [Drawing.Bitmap]::new(256, 256)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    $g.SmoothingMode = 'AntiAlias'
    $background = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#b4ecd4'))
    $ink = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#153b32'))
    foreach ($x in 0, 112) { foreach ($y in 0, 112) { $g.FillEllipse($background, $x, $y, 144, 144) } }
    $g.FillRectangle($background, 72, 0, 112, 256)
    $g.FillRectangle($background, 0, 72, 256, 112)
    $g.FillPolygon($ink, [Drawing.Point[]]@('51,83','128,38','205,83','128,128'))
    $g.FillPolygon($ink, [Drawing.Point[]]@('51,109','115,147','115,218','51,179'))
    $g.FillPolygon($ink, [Drawing.Point[]]@('141,147','205,109','205,179','141,218'))
    $png = [IO.MemoryStream]::new()
    $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
    $writer = [IO.BinaryWriter]::new([IO.File]::Create($path))
    try {
        $writer.Write([byte[]]@(0,0,1,0,1,0,0,0,0,0,1,0,32,0))
        $writer.Write([int]$png.Length)
        $writer.Write([int]22)
        $writer.Write($png.ToArray())
    } finally {
        $writer.Dispose()
        $png.Dispose()
        $g.Dispose()
        $ink.Dispose()
        $background.Dispose()
        $bitmap.Dispose()
    }
}
New-RoomsIcon "$tmp\Rooms.ico"
$webview = Join-Path $PSScriptRoot 'webview2'
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Core.dll "/reference:$webview\Microsoft.Web.WebView2.Core.dll" "/reference:$webview\Microsoft.Web.WebView2.WinForms.dll" "/resource:$webview\Microsoft.Web.WebView2.Core.dll,Rooms.WebView2.Core.dll" "/resource:$webview\Microsoft.Web.WebView2.WinForms.dll,Rooms.WebView2.WinForms.dll" "/resource:$webview\WebView2Loader.dll,Rooms.WebView2Loader.dll" "/win32icon:$tmp\Rooms.ico" "/out:$out\Rooms.exe" "$PSScriptRoot\Rooms.cs"
if ($LASTEXITCODE -ne 0) { throw '编译启动器失败，请确认 Rooms 未运行。' }
Copy-Item -LiteralPath "$webview\LICENSE.txt" -Destination "$out\WebView2-LICENSE.txt" -Force
& $compiler /nologo /target:exe /optimize+ "/out:$out\runtime\Restricted.exe" "$PSScriptRoot\Restricted.cs"
if ($LASTEXITCODE -ne 0) { throw '编译权限助手失败。' }
$files = @('package.json','LICENSE','使用说明.txt')
$files += 'api-fetch.ts api-agent.ts api.ts clarify.ts controls.ts verification.ts isolation.ts adapter.ts blueprint.ts cli.ts desktop.ts diff.ts dsh-login.yml dsh-mcp-gateway.yml dsh-model.yml dsh-off-blender.yml dsh-off-browse.yml dsh-off-comsol.yml dsh-off-github.yml dsh-off-playwright.yml flow.ts game-skills.ts persistent.ts project-root.ts proxy.ts skills.json update-fetch.ts updates.ts handoff.ts mcp-gateway.ts policy.ts protocol.ts server.ts service.ts store.ts types.ts workbench.ts workflow-ai.ts'.Split(' ') | ForEach-Object { "src/$_" }
$files += 'i18n.js i18n-studio.js i18n-controls.js i18n-errors.js i18n-main.js markdown.js controls.js app.js index.html mark.svg workspace.svg org.css org.js studio.css studio.js style.css team.css team.js'.Split(' ') | ForEach-Object { "web/$_" }
foreach ($name in $files) { Copy-Item -LiteralPath "$root\$name" -Destination "$out\$name" -Force }
Copy-Item -LiteralPath $node -Destination "$out\runtime\node.exe" -Force
Copy-Item -LiteralPath $license -Destination "$out\runtime\LICENSE" -Force

$zip = "$root\dist\Rooms-windows-x64.zip"
$build = "$tmp\Rooms-$([guid]::NewGuid()).zip"
$archive = [IO.Compression.ZipFile]::Open($build,'Create')
try {
    foreach ($name in ($files + @('Rooms.exe','runtime/node.exe','runtime/Restricted.exe','runtime/LICENSE','WebView2-LICENSE.txt'))) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, "$out\$name", "Rooms/$name") | Out-Null
    }
} finally {
    $archive.Dispose()
}
Move-Item -LiteralPath $build -Destination $zip -Force
Write-Output "Rooms ($version) · $zip"

$releaseVersion = (Get-Content -LiteralPath "$root\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version
$installer = "$root\dist\Rooms-$releaseVersion-setup-x64.exe"
Copy-Item -LiteralPath $zip -Destination "$root\dist\Rooms-$releaseVersion-windows-x64.zip" -Force
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /reference:System.Windows.Forms.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll /reference:Microsoft.CSharp.dll "/resource:$zip,Rooms.zip" "/win32icon:$tmp\Rooms.ico" "/out:$installer" "$PSScriptRoot\Setup.cs"
if ($LASTEXITCODE -ne 0) { throw '编译安装程序失败。' }
$check = Start-Process -FilePath $installer -ArgumentList '--verify' -Wait -PassThru -WindowStyle Hidden
if ($check.ExitCode -ne 0) { throw '安装程序解包或升级自检失败。' }
Write-Output "Rooms $releaseVersion · $installer"
