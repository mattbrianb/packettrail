param([Parameter(Mandatory)][string]$Stage)
$ErrorActionPreference = 'Stop'
$bundle = Join-Path $Stage 'tools/WinDivert'
$cache = Join-Path $PSScriptRoot '../dist'
New-Item -Type Directory -Force $bundle,$cache | Out-Null
function Get-DivertArchive($file,$url,$expected) {
    $path = Join-Path $cache $file
    if (!(Test-Path $path)) { Invoke-WebRequest $url -OutFile $path }
    if ((Get-FileHash $path).Hash -ne $expected) { throw "Checksum mismatch for $file" }
    return $path
}
$zip = Get-DivertArchive 'WinDivert-2.2.2-A.zip' 'https://github.com/basil00/WinDivert/releases/download/v2.2.2/WinDivert-2.2.2-A.zip' '63CB41763BB4B20F600B6DE04E991A9C2BE73279E317D4D82F237B150C5F3F15'
$source = Get-DivertArchive 'divert-source.zip' 'https://codeload.github.com/basil00/WinDivert/zip/refs/tags/v2.2.2' '65EC79C9E6AFA99F648A3F4D1F6DB794640B40D0B65BD438770EA503EE14ECB7'
Expand-Archive $zip (Join-Path $cache 'vendor') -Force
$base = Join-Path $cache 'vendor/WinDivert-2.2.2-A'
if ((Get-AuthenticodeSignature "$base/x64/WinDivert64.sys").Status -ne 'Valid') { throw 'Invalid WinDivert driver signature' }
Copy-Item "$base/x64/WinDivert64.sys","$base/x64/WinDivert.dll","$base/LICENSE",$source $bundle -Force
'WinDivert 2.2.2-A by Basil @ https://reqrypt.org/windivert.html. Distributed under LGPLv3. See LICENSE and divert-source.zip.' | Set-Content "$bundle/NOTICE.txt"
