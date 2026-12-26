param([Parameter(Mandatory)][string]$Stage)
$ErrorActionPreference = 'Stop'
$bundle = Join-Path $Stage 'tools/iperf3'
$cache = Join-Path $PSScriptRoot '../dist/iperf-downloads'
New-Item -Type Directory -Force $bundle,$cache | Out-Null
function Get-VerifiedFile($name, $url, $hash) {
    $path = Join-Path $cache $name
    if (!(Test-Path $path) -or (Get-FileHash $path).Hash -ne $hash) {
        Invoke-WebRequest $url -OutFile $path
    }
    if ((Get-FileHash $path).Hash -ne $hash) { throw "Checksum mismatch for $name" }
    return $path
}
$zip = Get-VerifiedFile 'iperf3-win.zip' 'https://github.com/userdocs/iperf3-static/releases/download/3.22.1/iperf3-amd64-win.zip' '37745f9b416d21eec6ec027a3241a0bc561744398093192aa1b5a1ffbeb96437'
Expand-Archive $zip $bundle -Force
$source = Get-VerifiedFile 'iperf-3.22.1.tar.gz' 'https://downloads.es.net/pub/iperf/iperf-3.22.1.tar.gz' 'de018b5252e2a7068c89fac8b35a295d83334f2b7814aa9532a2a8107b04a4a9'
$runtimeSource = Get-VerifiedFile 'cygwin-3.6.12.tar.gz' 'https://codeload.github.com/cygwin/cygwin/tar.gz/refs/tags/cygwin-3.6.12' '2a16335c068add1b3a648b09d54394a2f980e782c140865bb8b56af2f0cf4cac'
Copy-Item $source,$runtimeSource $bundle
tar -xOf $source iperf-3.22.1/LICENSE | Set-Content (Join-Path $bundle 'iperf-LICENSE.txt')
if ($LASTEXITCODE) { throw 'Cannot extract iperf3 license' }
'Windows binary from userdocs/iperf3-static 3.22.1. Includes Cygwin 3.6.12. Sources and license texts are included in the accompanying archives.' | Set-Content (Join-Path $bundle 'NOTICE.txt')
