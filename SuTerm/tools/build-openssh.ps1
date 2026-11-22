[CmdletBinding()]
param(
    [string]$BuildDirectory,
    [string]$DestinationDirectory
)

$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
if (-not $BuildDirectory) {
    $BuildDirectory = Join-Path $projectDirectory 'src-tauri/target/openssh-build'
}
if (-not $DestinationDirectory) {
    $DestinationDirectory = Join-Path $projectDirectory 'vendor/openssh-byte-input'
}
foreach ($directory in @($BuildDirectory, $DestinationDirectory)) {
    if (-not [System.IO.Path]::IsPathRooted($directory) -or [System.IO.Path]::GetPathRoot($directory).Length -lt 3) {
        throw "Build and destination directories must be absolute paths. Received $directory"
    }
}
$BuildDirectory = [System.IO.Path]::GetFullPath($BuildDirectory)
$DestinationDirectory = [System.IO.Path]::GetFullPath($DestinationDirectory)

$sourceCommit = 'b8c08ef9da9450a94a9c5ef717d96a7bd83f3332'
$dependencies = @(
    [ordered]@{
        name = 'OpenSSH source'
        file = 'openssh-source.tar.gz'
        url = "https://codeload.github.com/PowerShell/openssh-portable/tar.gz/$sourceCommit"
        sha256 = '45f316a54fdc0d81a2f8e503ecf78958e0ffc953936a022efc8405b7f14dae0d'
    },
    [ordered]@{
        name = 'Official Win64 runtime'
        file = 'OpenSSH-Win64.zip'
        url = 'https://github.com/PowerShell/Win32-OpenSSH/releases/download/10.0.0.0p2-Preview/OpenSSH-Win64.zip'
        sha256 = '23f50f3458c4c5d0b12217c6a5ddfde0137210a30fa870e98b29827f7b43aba5'
    },
    [ordered]@{
        name = 'LibreSSL 4.2.0 headers'
        file = 'libressl-4.2.0.tar.gz'
        url = 'https://ftp.openbsd.org/pub/OpenBSD/LibreSSL/libressl-4.2.0.tar.gz'
        sha256 = '0f7dba44d7cb8df8d53f2cfbf1955254bc128e0089595f1aba2facfaee8408b2'
    },
    [ordered]@{
        name = 'Zlib 1.3.1'
        file = 'zlib-1.3.1.tar.gz'
        url = 'https://zlib.net/fossils/zlib-1.3.1.tar.gz'
        sha256 = '9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23'
    }
)

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere)) {
    throw 'Visual Studio 2022 C++ build tools are required.'
}
$visualStudio = & $vswhere -latest -version '[17.0,18.0)' -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $visualStudio) {
    throw 'Visual Studio 2022 C++ x64 build tools were not found.'
}
$vcvars = Join-Path $visualStudio 'VC/Auxiliary/Build/vcvars64.bat'
$buildEnvironment = & cmd.exe /d /c ('"' + $vcvars + '" >nul && set')
if ($LASTEXITCODE -ne 0) { throw 'Visual Studio environment initialization failed.' }
foreach ($line in $buildEnvironment) {
    if ($line -match '^([^=]+)=(.*)$') {
        [Environment]::SetEnvironmentVariable($matches[1], $matches[2], 'Process')
    }
}

$downloads = Join-Path $BuildDirectory 'downloads'
New-Item -ItemType Directory -Path $downloads -Force | Out-Null
foreach ($dependency in $dependencies) {
    $archive = Join-Path $downloads $dependency.file
    if (-not (Test-Path -LiteralPath $archive)) {
        Write-Host "Downloading $($dependency.name)"
        $temporaryArchive = "$archive.download"
        Invoke-WebRequest -Uri $dependency.url -OutFile $temporaryArchive -UseBasicParsing
        $actualHash = (Get-FileHash -LiteralPath $temporaryArchive -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $dependency.sha256) {
            throw "Checksum mismatch for $($dependency.name). Received $actualHash"
        }
        Move-Item -LiteralPath $temporaryArchive -Destination $archive -Force
    }
    $actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $dependency.sha256) {
        throw "Cached archive checksum mismatch for $($dependency.name). Received $actualHash"
    }
}

$source = Join-Path $BuildDirectory 'openssh-source'
$official = Join-Path $BuildDirectory 'official'
New-Item -ItemType Directory -Path $source -Force | Out-Null
foreach ($header in @('contrib/win32/win32compat/suterm_input.h', 'suterm_broker.h')) {
    $generatedHeader = Join-Path $source $header
    if (Test-Path -LiteralPath $generatedHeader) { Remove-Item -LiteralPath $generatedHeader }
}
& tar.exe -xzf (Join-Path $downloads 'openssh-source.tar.gz') -C $source --strip-components=1
if ($LASTEXITCODE -ne 0) { throw 'OpenSSH source extraction failed.' }
Expand-Archive -LiteralPath (Join-Path $downloads 'OpenSSH-Win64.zip') -DestinationPath $official -Force
foreach ($archive in @('libressl-4.2.0.tar.gz', 'zlib-1.3.1.tar.gz')) {
    & tar.exe -xzf (Join-Path $downloads $archive) -C $BuildDirectory
    if ($LASTEXITCODE -ne 0) { throw "Extraction failed for $archive" }
}

# A scratch Git root confines patch application to the downloaded source tree.
& git.exe -C $source init --quiet
if ($LASTEXITCODE -ne 0) { throw 'Scratch source initialization failed.' }
$patch = Join-Path $projectDirectory 'patches/openssh-byte-input.patch'
& git.exe -C $source apply --check $patch
if ($LASTEXITCODE -ne 0) { throw 'The byte-input patch does not match the pinned source.' }
& git.exe -C $source apply $patch
if ($LASTEXITCODE -ne 0) { throw 'Applying the byte-input patch failed.' }

$projects = Join-Path $source 'contrib/win32/openssh'
$dependencyRoot = Join-Path $projects 'vcpkg_installed/x64-custom/x64-custom'
$includeDirectory = Join-Path $dependencyRoot 'include'
$importDirectory = Join-Path $dependencyRoot 'bin'
$libraryDirectory = Join-Path $dependencyRoot 'lib'
New-Item -ItemType Directory -Path $includeDirectory, $importDirectory, $libraryDirectory -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $BuildDirectory 'libressl-4.2.0/include/openssl') -Destination $includeDirectory -Recurse -Force
$zlib = Join-Path $BuildDirectory 'zlib-1.3.1'
Copy-Item -LiteralPath (Join-Path $zlib 'zlib.h'), (Join-Path $zlib 'zconf.h') -Destination $includeDirectory -Force

# The import library and headers match the official LibreSSL DLL exactly.
$officialRuntime = Join-Path $official 'OpenSSH-Win64'
$crypto = Join-Path $officialRuntime 'libcrypto.dll'
if ((Get-Item -LiteralPath $crypto).VersionInfo.FileVersion -ne '4.2.0.0') {
    throw 'The official LibreSSL DLL version does not match the pinned headers.'
}
$exports = & dumpbin.exe /exports $crypto
if ($LASTEXITCODE -ne 0) { throw 'Reading the official LibreSSL exports failed.' }
$symbols = foreach ($line in $exports) {
    if ($line -match '^\s+\d+\s+[0-9A-Fa-f]+\s+[0-9A-Fa-f]+\s+(\S+)') { $matches[1] }
}
$definition = Join-Path $importDirectory 'libcrypto.def'
[System.IO.File]::WriteAllText($definition, "LIBRARY libcrypto.dll`nEXPORTS`n" + ($symbols -join "`n"))
& lib.exe /nologo /machine:x64 "/def:$definition" "/out:$(Join-Path $importDirectory 'libcrypto.lib')"
if ($LASTEXITCODE -ne 0) { throw 'Generating the LibreSSL import library failed.' }

$zlibSources = @('adler32.c', 'compress.c', 'crc32.c', 'deflate.c', 'gzclose.c', 'gzlib.c', 'gzread.c', 'gzwrite.c', 'infback.c', 'inffast.c', 'inflate.c', 'inftrees.c', 'trees.c', 'uncompr.c', 'zutil.c')
Push-Location $zlib
try {
    & cl.exe /nologo /c /O2 /MT /D_CRT_SECURE_NO_WARNINGS $zlibSources
    if ($LASTEXITCODE -ne 0) { throw 'Zlib compilation failed.' }
    $zlibObjects = $zlibSources | ForEach-Object { $_ -replace '\.c$', '.obj' }
    & lib.exe /nologo "/out:$(Join-Path $libraryDirectory 'zlib.lib')" $zlibObjects
    if ($LASTEXITCODE -ne 0) { throw 'Creating the Zlib archive failed.' }
}
finally { Pop-Location }

$env:CL = '/I"' + $includeDirectory + '" /utf-8 /DWITH_DSA=1'
$sdkVersion = $env:WindowsSDKVersion.TrimEnd('\')
[xml]$paths = Get-Content (Join-Path $projects 'paths.targets')
$paths.Project.PropertyGroup.WindowsSDKVersion = $sdkVersion
$paths.Save((Join-Path $projects 'paths.targets'))
$msbuild = Join-Path $visualStudio 'MSBuild/Current/Bin/MSBuild.exe'
$log = Join-Path $BuildDirectory 'openssh-build.log'
# This recipe uses the installed standard v143 runtime libraries.
foreach ($project in @('config', 'libssh', 'openbsd_compat', 'win32iocompat', 'ssh', 'ssh-pkcs11-helper')) {
    & $msbuild (Join-Path $projects "$project.vcxproj") /t:Rebuild /m /nologo /p:Platform=x64 /p:Configuration=Release /p:SpectreMitigation=false /p:VcpkgEnabled=false "/p:SolutionDir=$projects\" /v:minimal "/flp:logfile=$log;verbosity=normal;append"
    if ($LASTEXITCODE -ne 0) { throw "OpenSSH compilation failed. See $log" }
}

$runtimeDestination = $DestinationDirectory
$DestinationDirectory = Join-Path $BuildDirectory 'runtime-next'
New-Item -ItemType Directory -Path $DestinationDirectory -Force | Out-Null
foreach ($file in @('ssh.exe', 'ssh-pkcs11-helper.exe')) {
    Copy-Item -LiteralPath (Join-Path $source "bin/x64/Release/$file") -Destination $DestinationDirectory -Force
}
foreach ($file in @('libcrypto.dll', 'ssh-sk-helper.exe', 'LICENSE.txt', 'NOTICE.txt')) {
    Copy-Item -LiteralPath (Join-Path $officialRuntime $file) -Destination $DestinationDirectory -Force
}
Copy-Item -LiteralPath (Join-Path $BuildDirectory 'libressl-4.2.0/COPYING') -Destination (Join-Path $DestinationDirectory 'LibreSSL-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $zlib 'README') -Destination (Join-Path $DestinationDirectory 'zlib-LICENSE.txt') -Force
$files = foreach ($file in @('ssh.exe', 'libcrypto.dll', 'ssh-sk-helper.exe', 'ssh-pkcs11-helper.exe', 'LICENSE.txt', 'NOTICE.txt', 'LibreSSL-LICENSE.txt', 'zlib-LICENSE.txt')) {
    $path = Join-Path $DestinationDirectory $file
    [ordered]@{
        name = $file
        bytes = (Get-Item -LiteralPath $path).Length
        sha256 = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
    }
}
$manifest = [ordered]@{
    schemaVersion = 1
    upstream = [ordered]@{
        repository = 'https://github.com/PowerShell/openssh-portable'
        commit = $sourceCommit
        version = 'OpenSSH_for_Windows_10.0p2'
        release = '10.0.0.0p2-Preview'
    }
    modification = 'Root-only versioned capability/attempt/sequence status and effective-config reports use a non-inheritable private pipe; auth and accepted session requests are separate. Remote/dynamic forwarding uses v2 readiness with confirmed allocated remote ports. Application-private broker v3 shares one authenticated transport with raw per-channel pipes, security-context generations, trusted keepalive health and independently owned asynchronous terminal LocalCommand. Standard external Windows mux retains its upstream support boundary. SuTerm opt-in console byte decoder in tncon.c and authentication unescaping in misc.c through the added suterm_input.h header. Client defaults in readconf.c retain Windows OpenSSH 8.6 legacy algorithm compatibility. Opt-in local TCP forwarding preserves an explicit rule across config clearing, isolates automatic ProxyJump transports, reports nonce-bound readiness, and binds exclusively on IPv4 loopback. Root-only SFTP subsystem isolation consumes a private mode before config and recursively isolates automatic ProxyJump transports.'
    protocol = [ordered]@{
        version = 1
        encoding = 'UTF-8 private-use Unicode pairs'
        environment = 'SUTERM_BYTE_INPUT=1'
        prefix = 'U+E100'
        literalPrefix = 'U+E100 U+E100'
        byteBase = 'U+E000'
        byteRange = 'U+E100 followed by U+E000 through U+E0FF'
        invalidPair = 'Preserve both Unicode characters'
    }
    statusProtocol = [ordered]@{
        version = 1
        endpoint = 'SUTERM_REPORT_PIPE / private non-inheritable Windows named pipe, root PID verified'
        authority = 'SUTERM_REPORT_CAP + SUTERM_REPORT_ATTEMPT consumed from CRT and Win32 before user config'
        records = 'version/auth/ready/end/config/config-end with strictly increasing sequence and hex UTF-8 payload'
        ready = 'SSH channel success for shell/exec/subsystem; SessionType none reports authenticated transport readiness'
        multiplexing = 'Application-private shared broker v3 with OpenSSH connection configuration snapshots; standard external mux follows Windows upstream support'
    }
    forwardingProtocol = [ordered]@{
        version = 2
        environment = 'SUTERM_FORWARD_NONCE (64 lowercase hex characters, consumed before config)'
        transportOption = '-Z (automatic ProxyJump only; no rule or nonce inheritance)'
        ready = 'stdout: SUTERM_FORWARD_READY<TAB>2<TAB>nonce<TAB>local|remote|dynamic<TAB>127.0.0.1<TAB>actualListenPort<TAB>target-or--<TAB>targetPort-or-0<LF>; remote waits for server confirmation'
        listener = 'AF_INET / 127.0.0.1 / SO_EXCLUSIVEADDRUSE / runtime TCP port reservation with a separate unbound owner'
    }
    sftpProtocol = [ordered]@{
        version = 1
        environment = 'SUTERM_SFTP_MODE=1 (root only, consumed from CRT and Win32 before config)'
        subsystem = 'sftp / SessionType=subsystem / StdinNull=no / RequestTTY=no'
        isolation = 'clear all config forwarding, Tunnel=no, no LocalCommand/RemoteCommand, no agent/X11 forwarding, no control multiplexing or background fork'
        transportOption = '-Z (recursive automatic ProxyJump children; no root mode or forward nonce inheritance)'
        authentication = 'Job-owned ASKPASS endpoint/token remain inheritable for proxy authentication'
        scope = 'Match exec and external ProxyCommand retain user config semantics; arbitrary external programs are not controlled by the private mode'
    }
    build = [ordered]@{
        architecture = 'x64'
        configuration = 'Release'
        toolset = 'v143'
        compilerVersion = $env:VCToolsVersion.TrimEnd('\')
        windowsSdk = $sdkVersion
        spectreMitigation = $false
        dsaKeySupport = $true
        pkcs11Helper = 'Built from the pinned source with WITH_DSA'
        legacyClientDefaults = @('ssh-rsa', 'ssh-rsa-cert-v01@openssh.com', 'hmac-sha1', 'hmac-sha1-etm@openssh.com')
        recipe = 'tools/build-openssh.ps1'
        patch = 'patches/openssh-byte-input.patch'
        patchSha256 = (Get-FileHash -LiteralPath $patch -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    dependencies = $dependencies
    files = @($files)
    brokerProtocol = [ordered]@{
        version = 3
        transport = 'Separate private command/event named pipes with process/capability/epoch/sequence verification'
        data = 'Independent raw stdin/stdout/stderr named pipes attached to per-channel OpenSSH descriptors'
        security = 'Actual OpenSSH config, identity, certificate, revocation and known-host sources fingerprinted before channel acquisition'
        operations = 'terminal/exec/subsystem/direct-tcpip/local/remote/dynamic/resize/eof/close/keepalive/LocalCommand/signal/break/local-input'
        localCommand = 'One nested Job per terminal attempt with asynchronous bounded stdio and exact remote-window credit accounting'
        budget = [ordered]@{
            channels = 128
            frameBytes = 65536
            pipeBytes = 262144
            forwardStreamsPerOwner = 32
            forwardStreamsTotal = 256
            localStreamMarks = 256
        }
        proxySources = [ordered]@{
            version = 1
            transport = 'Separate message-mode source pipe connected by root PID, inherited only across automatic ProxyJump spawn'
            authority = 'Independent source capability and epoch, per-sender PID/image/Job membership and increasing sequence'
            records = 'config/identity/certificate/revocation/known-host sources, actual per-jump effective configuration, recursive child PID, authentication source seal and external ProxyCommand scope'
            readiness = 'Root authentication and every recursively announced automatic jump source seal precede consumer channel open'
            budget = [ordered]@{ processes = 64; metadataBytes = 8388608; sourceFiles = 128; sourceFileBytes = 16777216 }
        }
        outputSources = [ordered]@{
            version = 1
            records = 'Private op119 reports independent stdout/stderr continuous absolute start/end offsets and remote/LocalCommand origin after actual raw writes'
            validation = 'Root PID, capability, epoch, channel and sequence verified before bounded source attribution'
            budget = [ordered]@{ terminalBytesPerStream = 4194304; terminalSpansPerStream = 1024; waitMilliseconds = 30000 }
        }
        localInput = [ordered]@{
            version = 1
            request = 'Private op8 hex payload preserves raw NUL bytes and binds replies to one consumer LocalCommand input'
            lifetime = 'Active parent and local input handle verified before enqueue and each credited write; expired replies discarded without remote fallback'
            budget = [ordered]@{ queuedBytesPerConsumer = 4096; writeBytes = 1024 }
        }
        passwordAuthentication = [ordered]@{
            version = 1
            records = 'Root-only op120 effective host, account, port and initial verified host key fingerprint, op121 per-attempt password or eligible single-prompt non-echo keyboard-interactive login password prompt and op122 method result'
            response = 'Private command op9 binds the password response to the request sequence; the inherited ASKPASS endpoint has no access'
        }
    }
}
$manifestJson = (($manifest | ConvertTo-Json -Depth 8) -replace "\r?\n", "`r`n") + "`r`n"
[System.IO.File]::WriteAllText((Join-Path $DestinationDirectory 'manifest.json'), $manifestJson, [System.Text.UTF8Encoding]::new($false))
& (Join-Path $DestinationDirectory 'ssh.exe') -V
if ($LASTEXITCODE -ne 0) { throw 'The built OpenSSH executable failed its version check.' }
New-Item -ItemType Directory -Path $runtimeDestination -Force | Out-Null
foreach ($file in $files) {
    Copy-Item -LiteralPath (Join-Path $DestinationDirectory $file.name) -Destination $runtimeDestination -Force
    if ((Get-FileHash -LiteralPath (Join-Path $runtimeDestination $file.name) -Algorithm SHA256).Hash.ToLowerInvariant() -ne $file.sha256) {
        throw "Pinned runtime publication hash mismatch for $($file.name)"
    }
}
Copy-Item -LiteralPath (Join-Path $DestinationDirectory 'manifest.json') -Destination $runtimeDestination -Force
Write-Host "Built SuTerm OpenSSH byte-input runtime in $runtimeDestination"
