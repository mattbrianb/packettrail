param(
    [Parameter(Mandatory)][string]$Payload,
    [Parameter(Mandatory)][string]$Installer,
    [string]$Uninstaller
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $Payload).Path
$files=@(Get-Item -LiteralPath $Installer)
if($Uninstaller){
    $files += Get-Item -LiteralPath $Uninstaller
} elseif(!(Get-ChildItem -LiteralPath $root -File -Filter 'unins???.exe')){
    throw 'Supply -Uninstaller with the Inno signing file or check an installed directory containing the uninstaller.'
}
foreach($path in 'packettrail.exe','tools/WinDivert/WinDivert.dll','tools/WinDivert/WinDivert64.sys'){
    $required=Join-Path $root $path
    if(!(Test-Path -LiteralPath $required -PathType Leaf)){throw "Missing $path"}
    $files += Get-Item -LiteralPath $required
}
$files += Get-ChildItem -LiteralPath $root -Recurse -File -Force | Where-Object {
    $stream=$_.OpenRead()
    try { $stream.ReadByte() -eq 77 -and $stream.ReadByte() -eq 90 } finally { $stream.Dispose() }
}
$pins=@{
    'WinDivert.dll'='c1e060ee19444a259b2162f8af0f3fe8c4428a1c6f694dce20de194ac8d7d9a2'
    'WinDivert64.sys'='8da085332782708d8767bcace5327a6ec7283c17cfb85e40b03cd2323a90ddc2'
}
foreach($name in $pins.Keys){
    if((Get-FileHash -LiteralPath (Join-Path $root "tools/WinDivert/$name")).Hash -ne $pins[$name]){throw "Unreviewed $name. Check the runtime pins."}
}
if(Test-Path -LiteralPath (Join-Path $root 'tools/iperf3')){throw 'Legacy iperf3 package found. Use a clean stage.'}
Write-Warning 'WHCP evidence and Microsoft driver review required independently of Authenticode.'
$failed=0
foreach($file in ($files | Sort-Object FullName -Unique)){
    $sig=Get-AuthenticodeSignature -LiteralPath $file.FullName
    if($sig.Status -ne 'Valid'){ $failed++ }
    [pscustomobject]@{File=$file.Name;Status=$sig.Status.ToString();Publisher=$sig.SignerCertificate.Subject}
}
if($failed){throw "$failed untrusted or unsigned files. Do not submit this installer."}
Write-Output 'Local signature check passed. Verify the installed files, uninstaller, trusted chain and driver certification separately.'
