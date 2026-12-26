param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Revision
)
$ErrorActionPreference = 'Stop'
$file = (Get-Item -LiteralPath $Executable).FullName
$metadata = go version -m -json $file
if ($LASTEXITCODE) { throw 'Unable to inspect Go build metadata' }
$build = ($metadata -join "`n") | ConvertFrom-Json
if ($build.Path -cne 'packettrail/cmd/packettrail') { throw 'Unexpected program entry point' }
$settings = @{}
foreach ($entry in $build.Settings) { $settings[$entry.Key] = $entry.Value }
$expected = @{
    GOOS = 'windows'
    GOARCH = 'amd64'
    vcs = 'git'
    'vcs.revision' = $Revision
    'vcs.modified' = 'false'
}
foreach ($key in $expected.Keys) {
    if ($settings[$key] -cne $expected[$key]) {
        throw "Unexpected $key in Windows build. Expected $($expected[$key]), got $($settings[$key])"
    }
}
Write-Output "Windows build metadata matches $Revision. SHA256 $((Get-FileHash -LiteralPath $file).Hash)"
