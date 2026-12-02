#requires -Version 7.2
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
# CwsPublisher.cs / Publish-Amo.cs の通信を伴わない private 関数を、ネットワークを使わず検証する。
# 本番の入口（Publish-Cws.ps1 / Publish-Amo.ps1）と同じく Add-Type で名前空間を置換してコンパイルする。
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$cwsSource = [IO.File]::ReadAllText((Join-Path $repo 'scripts/CwsPublisher.cs'))
$amoSource = [IO.File]::ReadAllText((Join-Path $repo 'scripts/Publish-Amo.cs'))
$id = [Guid]::NewGuid().ToString('N')
Add-Type -TypeDefinition $cwsSource.Replace('__SOURCE_HASH__', "T$id")
Add-Type -TypeDefinition $amoSource.Replace('Kagayoi.AmoSource', "Kagayoi.AmoTest_$id")
# 共通の実行器は各 Run.ps1 が自分でコンパイルする。同じ pwsh で 2 つの Run.ps1 を続けて実行しない（型が重複する）。
Add-Type -Path @((Join-Path $PSScriptRoot '../Common/CaseRunner.cs'), (Join-Path $PSScriptRoot 'PublisherPureTests.cs')) -ErrorAction Stop
$cws = "Kagayoi.Cws.T$id.Publisher" -as [type]
$amo = "Kagayoi.AmoTest_$id.Publisher" -as [type]
if (!$cws -or !$amo) { throw 'Publisher types were not compiled.' }
[Kagayoi.Publishers.Tests.PublisherPure]::Run($cws, $amo)
