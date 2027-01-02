; Derived from the Tauri CLI 2.12.4 NSIS template (MIT, see LICENSE-MIT).
; https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.4/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi
Unicode true
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var WixMode
Var OldMainBinaryName
Var ReinstallAction
Var ReinstallPageCheck
Var ReinstallContext
Var SuVenirUpgradeDir
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

# additional plugins
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon
!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

; Installer sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Enable header images for installer and uninstaller pages when either image is configured.
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

; Uninstaller header image
!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

; Uninstaller icon
!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

!insertmacro SuVenirOuter ""
!insertmacro SuVenirOuter "un."

!if "${PRODUCTNAME}" == "SuWifi"
; $5 is the directory on entry and its volume:file-index pair on return.
; Follow reparse points. Only a missing path may legitimately have no identity.
!macro SuVenirDirectoryId
  System::Call 'kernel32::CreateFileW(w r5, i 0, i 7, p 0, i 3, i 0x02000000, p 0) p.r6 ?e'
  Pop $7
  ${If} $6 P= -1
    ${If} $7 = 2
    ${OrIf} $7 = 3
      StrCpy $5 ""
    ${Else}
      StrCpy $5 "error"
    ${EndIf}
    Return
  ${EndIf}
  System::Alloc 52
  Pop $7
  StrCpy $5 "error"
  ${If} $7 P<> 0
    System::Call 'kernel32::GetFileInformationByHandle(p r6, p r7) i.r8'
    ${If} $8 <> 0
      ; BY_HANDLE_FILE_INFORMATION DWORD offsets 7, 11 and 12.
      System::Call '*$7(i,i,i,i,i,i,i,i.r5,i,i,i,i.r8,i.r9)'
      StrCpy $5 "$5:$8:$9"
    ${EndIf}
    System::Free $7
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r6)'
!macroend

!macro SuVenirCheckServiceDir path unattendedExit
  ClearErrors
  StrCpy $0 ""
  ${If} ${path} != ""
    ; A trailing separator lets GetFullPathName resolve a not-yet-created directory.
    GetFullPathName $0 "${path}\"
    ${IfThen} ${Errors} ${|} StrCpy $0 "" ${|}
  ${EndIf}
  ${If} $0 != ""
    StrLen $1 $0
    StrCpy $2 $0 1 -1
    ${If} $1 > 3
    ${AndIf} $2 == "\"
      StrCpy $0 $0 -1
    ${EndIf}
    System::Call 'kernel32::GetLongPathNameW(w r0, w .r1, i ${NSIS_MAX_STRLEN}) i.r2'
    ${If} $2 >= ${NSIS_MAX_STRLEN}
      StrCpy $0 ""
    ${ElseIf} $2 > 0
      StrCpy $0 $1
    ${Else}
      ; A short Program Files parent may exist before the service directory does.
      StrCpy $1 $0 7 -7
      ${If} $1 == "\SuWifi"
        StrCpy $1 $0 -7
        System::Call 'kernel32::GetLongPathNameW(w r1, w .r2, i ${NSIS_MAX_STRLEN}) i.r3'
        ${If} $3 > 0
        ${AndIf} $3 < ${NSIS_MAX_STRLEN}
          StrCpy $0 "$2\SuWifi"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ${If} $0 == "$PROGRAMFILES64\SuWifi"
  ${OrIf} $0 == "$PROGRAMFILES\SuWifi"
    StrCpy $0 ""
  ${ElseIf} $0 != ""
    StrCpy $5 $0
    ${CallArtificialFunction} SuVenirDirectoryId
    ${If} $5 == "error"
      StrCpy $0 ""
    ${ElseIf} $5 != ""
      StrCpy $1 $5
      StrCpy $5 "$PROGRAMFILES64\SuWifi"
      ${CallArtificialFunction} SuVenirDirectoryId
      StrCpy $2 $5
      StrCpy $5 "$PROGRAMFILES\SuWifi"
      ${CallArtificialFunction} SuVenirDirectoryId
      ${If} $2 == "error"
      ${OrIf} $5 == "error"
      ${OrIf} $1 == $2
      ${OrIf} $1 == $5
        StrCpy $0 ""
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $0 == ""
    ${If} ${Silent}
    ${OrIf} $PassiveMode = 1
    ${OrIf} $UpdateMode = 1
      SetErrorLevel 2
      ${unattendedExit}
    ${EndIf}
    MessageBox MB_ICONSTOP "$(serviceDirConflict)"
    SetErrors
  ${EndIf}
!macroend

Function SuVenirValidateInstallDir
  !insertmacro SuVenirCheckServiceDir $INSTDIR Abort
FunctionEnd

Function SuVenirInitialDir
  Call SuVenirValidateInstallDir
  ${If} ${Errors}
    !if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\SuWifi"
    !else
      StrCpy $INSTDIR "$PROGRAMFILES64\SuWifi Desktop"
    !endif
    ClearErrors
  ${EndIf}
FunctionEnd

Function SuVenirDirectoryLeave
  Call SuVenirValidateInstallDir
  ${IfThen} ${Errors} ${|} Abort ${|}
FunctionEnd
!endif

; 1. Welcome Page
!define MUI_WELCOMEPAGE_TITLE "$(welcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(welcomeText)"
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!define MUI_PAGE_CUSTOMFUNCTION_SHOW SuVenirWelcomeShow
!insertmacro MUI_PAGE_WELCOME
Function SuVenirWelcomeShow
  sukit_ui::BindPage welcome $mui.WelcomePage "$(welcomeTitle)" "$(welcomeIntro)" "$(runtimeInfo)" "$(dataInfo)" "$(exitHint)"
FunctionEnd

; 2. License Page (if defined)
!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW SuVenirLicenseShow
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
  Function SuVenirLicenseShow
    sukit_ui::BindPage license $mui.LicensePage
  FunctionEnd
!endif

; 3. Install mode (if it is set to `both`)
!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW SuVenirModeShow
  !if "${PRODUCTNAME}" == "SuWifi"
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE SuVenirInitialDir
  !endif
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
  Function SuVenirModeShow
    sukit_ui::BindPage mode $MultiUser.InstallModePage $MultiUser.InstallModePage.Text $MultiUser.InstallModePage.AllUsers $MultiUser.InstallModePage.CurrentUser
  FunctionEnd
!endif

; 4. Custom page to ask user if he wants to reinstall/uninstall
;    only if a previous installation was detected
Page custom PageReinstall PageLeaveReinstall

; Find a previous WiX installation and set $R6 to its uninstall registry key, or to "" if none.
;
; A WiX installer stores the installation info in registry
; using a UUID and so we have to loop through all keys under
; `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall`
; and check if `DisplayName` and `Publisher` keys match ${PRODUCTNAME} and ${MANUFACTURER}
;
; This has a potential issue that there maybe another installation that matches
; our ${PRODUCTNAME} and ${MANUFACTURER} but wasn't installed by our WiX installer,
; however, this should be fine since the user will have to confirm the uninstallation
; and they can chose to abort it if doesn't make sense.
Function FindWixInstall
  StrCpy $R6 ""
  StrCpy $0 0
  wix_loop:
    EnumRegKey $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" wix_loop_done ; Exit loop if there is no more keys to loop on
    IntOp $0 $0 + 1
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "Publisher"
    StrCmp $R0 "${PRODUCTNAME}" 0 wix_loop
    StrCmp $R1 "${MANUFACTURER}" 0 wix_loop
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $R1 $R0 "L"
    ${StrLoc} $R0 $R1 "msiexec" ">"
    StrCmp $R0 0 0 wix_loop
    StrCpy $R6 "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1"
    Goto wix_loop_done
  wix_loop_done:
FunctionEnd

Function PageReinstall
  StrCpy $SuVenirUpgradeDir ""
  StrCpy $WixMode 0
  StrCpy $ReinstallAction "uninstall"
  ; Uninstall previous WiX installation if exists.
  Call FindWixInstall
  ${If} $R6 != ""
    StrCpy $WixMode 1
    Goto compare_version
  ${EndIf}

  ; Check if there is an existing installation, if not, abort the reinstall page
  ReadRegStr $R0 SHCTX "${UNINSTKEY}" ""
  ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
  ${IfThen} "$R0$R1" == "" ${|} Abort ${|}

  compare_version:
  StrCpy $R4 "$(older)"
  ${If} $WixMode = 1
    ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
  ${Else}
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}
  ${IfThen} $R0 == "" ${|} StrCpy $R4 "$(unknown)" ${|}

  StrCpy $0 "$WixMode|$R0|$INSTDIR"
  !if "${INSTALLMODE}" == "both"
    StrCpy $0 "$MultiUser.InstallMode|$0"
  !endif
  ${If} $0 != $ReinstallContext
    StrCpy $ReinstallPageCheck ""
    StrCpy $ReinstallContext $0
  ${EndIf}

  nsis_tauri_utils::SemverCompare "${VERSION}" $R0
  Pop $R0

  ; Read the install choice header through $R5 so a custom language file that only
  ; defines the misspelled `choowHowToInstall` still shows its own text
  StrCpy $R5 "$(chooseHowToInstall)"
  ${IfThen} $R5 == "" ${|} StrCpy $R5 "$(choowHowToInstall)" ${|}

  ${If} $WixMode = 1
    StrCpy $R1 "$(migrateWix)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    StrCpy $R3 "$(dontUninstall)"
    StrCpy $ReinstallPageCheck 1
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$R5"
  ${ElseIf} $R0 = 0
    StrCpy $R1 "$(alreadyInstalledLong)"
    StrCpy $R2 "$(addOrReinstall)"
    StrCpy $R3 "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ; Upgrading
  ${ElseIf} $R0 = 1
    StrCpy $R1 "$(olderOrUnknownVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    StrCpy $R3 "$(dontUninstall)"
    Call SuVenirPreferInPlaceUpgrade
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$R5"
  ; Downgrading
  ${ElseIf} $R0 = -1
    StrCpy $R1 "$(newerVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    !if "${ALLOWDOWNGRADES}" == "true"
      StrCpy $R3 "$(dontUninstall)"
    !else
      StrCpy $R3 "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$R5"
  ${Else}
    Abort
  ${EndIf}

  ${If} $ReinstallPageCheck == ""
    ${If} $SuVenirUpgradeDir != ""
      StrCpy $ReinstallPageCheck 2
    ${Else}
      StrCpy $ReinstallPageCheck 1
    ${EndIf}
  ${EndIf}
  Call SuVenirResolveReinstall
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Call PageLeaveReinstall
    Abort
  ${EndIf}

  nsDialogs::Create 1018
  Pop $R4
  ${If} $R4 == error
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

  ${NSD_CreateLabel} 0 0 100% 36u $R1
  Pop $R1
  ${NSD_CreateFirstRadioButton} 12u 46u -12u 16u $R2
  Pop $R2
  SendMessage $R2 0x00F8 1 0 ; BM_SETDONTCLICK
  ${NSD_OnClick} $R2 PageReinstallUpdateSelection
  ${NSD_CreateAdditionalRadioButton} 12u 70u -12u 16u $R3
  Pop $R3
  SendMessage $R3 0x00F8 1 0
  ${NSD_OnClick} $R3 PageReinstallUpdateSelection
  ${IfThen} $WixMode = 1 ${|} EnableWindow $R3 0 ${|}
  !if "${ALLOWDOWNGRADES}" == "false"
    ${IfThen} $R0 = -1 ${|} EnableWindow $R3 0 ${|}
  !endif

  Call SuVenirSyncReinstallRadios
  Call SuVenirSyncReinstallPrimaryButton
  ${If} $SuVenirUpgradeDir != ""
    sukit_ui::BindPage maintenance $R4 $R1 $R2 $R3 "$(removeFirstInfo)" "$(upgradeInfo)" "$(recommended)"
  ${ElseIf} $WixMode = 0
  ${AndIf} $R0 = 0
    sukit_ui::BindPage maintenance $R4 $R1 $R2 $R3 "$(repairInfo)" "$(removeFirstInfo)" ""
  ${Else}
    sukit_ui::BindPage maintenance $R4 $R1 $R2 $R3 "$(removeFirstInfo)" "$(directInfo)" ""
  ${EndIf}
  ${If} $ReinstallPageCheck = 2
    ${NSD_SetFocus} $R3
  ${Else}
    ${NSD_SetFocus} $R2
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function SuVenirPreferInPlaceUpgrade
  ; The first comparison also treats invalid installed versions as older.
  ; Comparing against an invalid value distinguishes a valid installed version.
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  nsis_tauri_utils::SemverCompare "$0" ""
  Pop $0
  ${If} $0 != 1
    Return
  ${EndIf}

  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayName"
  ReadRegStr $1 SHCTX "${UNINSTKEY}" "Publisher"
  ReadRegStr $2 SHCTX "${UNINSTKEY}" "MainBinaryName"
  ReadRegStr $3 SHCTX "${MANUPRODUCTKEY}" ""
  ReadRegStr $4 SHCTX "${UNINSTKEY}" "InstallLocation"
  ReadRegStr $5 SHCTX "${UNINSTKEY}" "UninstallString"
  ${If} $0 == "${PRODUCTNAME}"
  ${AndIf} $1 == "${MANUFACTURER}"
  ${AndIf} $2 == "${MAINBINARYNAME}.exe"
  ${AndIf} $3 != ""
  ${AndIf} $3 == $INSTDIR
  ${AndIf} $4 == "$\"$3$\""
  ${AndIf} $5 == "$\"$3\uninstall.exe$\""
  ${AndIf} ${FileExists} "$3\${MAINBINARYNAME}.exe"
  ${AndIf} ${FileExists} "$3\uninstall.exe"
    StrCpy $R1 "$(upgradeDetected)"
    StrCpy $R3 "$(upgradeInPlace)"
    StrCpy $SuVenirUpgradeDir $3
  ${EndIf}
FunctionEnd

Function PageReinstallUpdateSelection
  Pop $0
  ${If} $0 != $R2
  ${AndIf} $0 != $R3
    Return
  ${EndIf}
  System::Call 'user32::IsWindowEnabled(p r0) i.r1'
  ${IfThen} $1 = 0 ${|} Return ${|}
  SendMessage $0 ${BM_GETCHECK} 0 0 $1
  ${IfThen} $1 <> ${BST_CHECKED} ${|} Return ${|}
  ${If} $0 == $R2
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
  Call SuVenirSyncReinstallRadios
  Call SuVenirResolveReinstall
  Call SuVenirSyncReinstallPrimaryButton
FunctionEnd

Function SuVenirSyncReinstallRadios
  StrCpy $0 $R2
  StrCpy $1 $R3
  ${If} $ReinstallPageCheck = 2
    StrCpy $0 $R3
    StrCpy $1 $R2
  ${EndIf}
  SendMessage $1 ${BM_SETCHECK} ${BST_UNCHECKED} 0
  SendMessage $0 ${BM_SETCHECK} ${BST_CHECKED} 0
  System::Call 'user32::GetWindowLongW(p r0, i -16) i.r2'
  IntOp $2 $2 | ${WS_TABSTOP}
  System::Call 'user32::SetWindowLongW(p r0, i -16, i r2)'
  System::Call 'user32::GetWindowLongW(p r1, i -16) i.r2'
  IntOp $2 $2 & 0xFFFEFFFF
  System::Call 'user32::SetWindowLongW(p r1, i -16, i r2)'
FunctionEnd

Function SuVenirSyncReinstallPrimaryButton
  !if "${STARTMENUFOLDER}" == ""
    ${If} $ReinstallAction == "inplace"
    ${AndIf} $SuVenirUpgradeDir != ""
      SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
      Return
    ${EndIf}
  !endif
  SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(^NextBtn)"
FunctionEnd

Function SuVenirResolveReinstall
  ; Same-version repair is first. Upgrades and downgrades list removal first.
  StrCpy $ReinstallAction "uninstall"
  ${If} $WixMode = 1
    Return
  ${EndIf}
  ${If} $UpdateMode = 1
    ${If} $SuVenirUpgradeDir != ""
      StrCpy $ReinstallAction "inplace"
    ${ElseIf} $R0 = 0
      ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
      ${If} $0 != ""
      ${AndIf} $0 == $INSTDIR
        StrCpy $ReinstallAction "inplace"
        StrCpy $SuVenirUpgradeDir $0
      ${EndIf}
    ${EndIf}
  ${ElseIf} $R0 = 0
    ${IfThen} $ReinstallPageCheck = 1 ${|} StrCpy $ReinstallAction "inplace" ${|}
  ${ElseIf} $ReinstallPageCheck = 2
    StrCpy $ReinstallAction "inplace"
  ${EndIf}
FunctionEnd

Function SuVenirValidateReinstall
  SendMessage $R2 ${BM_GETCHECK} 0 0 $0
  SendMessage $R3 ${BM_GETCHECK} 0 0 $1
  ${If} $ReinstallPageCheck = 1
    ${IfThen} $0 <> ${BST_CHECKED} ${|} Abort ${|}
    ${IfThen} $1 <> ${BST_UNCHECKED} ${|} Abort ${|}
  ${ElseIf} $ReinstallPageCheck = 2
    ${IfThen} $0 <> ${BST_UNCHECKED} ${|} Abort ${|}
    ${IfThen} $1 <> ${BST_CHECKED} ${|} Abort ${|}
  ${Else}
    Abort
  ${EndIf}
  StrCpy $1 $ReinstallAction
  Call SuVenirResolveReinstall
  ${If} $1 != $ReinstallAction
    StrCpy $ReinstallAction $1
    Abort
  ${EndIf}
FunctionEnd

Function PageLeaveReinstall
  ${IfNot} ${Silent}
  ${AndIf} $PassiveMode <> 1
  ${AndIf} $UpdateMode <> 1
    Call SuVenirValidateReinstall
  ${EndIf}
  ${If} $ReinstallAction == "inplace"
    ${IfThen} $SuVenirUpgradeDir != "" ${|} StrCpy $INSTDIR $SuVenirUpgradeDir ${|}
    Return
  ${EndIf}
  ${If} $ReinstallAction == "uninstall"
    StrCpy $R7 "$INSTDIR\${MAINBINARYNAME}.exe"
    ${If} $WixMode = 0
      ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
      ${If} $4 != ""
        ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
        ${IfThen} $OldMainBinaryName == "" ${|} StrCpy $OldMainBinaryName "${MAINBINARYNAME}.exe" ${|}
        StrCpy $R7 "$4\$OldMainBinaryName"
        !if "${PRODUCTNAME}" == "SuWifi"
          ; The old uninstaller receives its own directory via _?= even with a new /D.
          !insertmacro SuVenirCheckServiceDir $4 Quit
          ${IfThen} ${Errors} ${|} Abort ${|}
        !endif
      ${EndIf}
    ${EndIf}
    HideWindow
    ClearErrors

    ${If} $WixMode = 1
      ReadRegStr $R1 HKLM "$R6" "UninstallString"
      ExecWait '$R1' $0
    ${Else}
      ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
      ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|} ; append /UPDATE
      ${IfThen} $PassiveMode = 1 ${|} StrCpy $R1 "$R1 /P" ${|} ; append /P
      ${IfThen} $4 != "" ${|} StrCpy $R1 "$R1 _?=$4" ${|} ; append uninstall directory
      ExecWait '$R1' $0
    ${EndIf}

    BringToFront

    ${IfThen} ${Errors} ${|} StrCpy $0 2 ${|} ; ExecWait failed, set fake exit code

    ${If} $0 <> 0
    ${OrIf} ${FileExists} "$R7"
      ${If} $PassiveMode = 1
      ${OrIf} $UpdateMode = 1
        SetErrorLevel 2
        Quit
      ${EndIf}
      ; User cancelled wix uninstaller? return to select un/reinstall page
      ${If} $WixMode = 1
      ${AndIf} $0 = 1602
        Abort
      ${EndIf}

      ; User cancelled NSIS uninstaller? return to select un/reinstall page
      ${If} $0 = 1
        Abort
      ${EndIf}

      ; Other errors? show generic error message and return to select un/reinstall page
      MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
      Abort
    ${EndIf}

    ; The NSIS uninstaller was run in place (`_?=`), so it cannot delete itself
    ; and the install directory, clean them up here once the uninstall succeeded
    ; https://nsis.sourceforge.io/Docs/Chapter3.html#:~:text=path%20contains%20spaces.-,3.2.3%20Examples,-installer.exe%20/NCRC
    StrCpy $SuVenirUpgradeDir ""
    ${If} $WixMode = 0
    ${AndIf} $4 != ""
      Delete "$4\uninstall.exe"
      RMDir "$4"
    ${EndIf}
  ${EndIf}
FunctionEnd

; 5. Choose install directory page
!define MUI_PAGE_HEADER_TEXT "$(directoryTitle)"
!define MUI_PAGE_HEADER_SUBTEXT "$(directorySubtitle)"
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(directoryText)"
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "$(destination)"
!define MUI_PAGE_CUSTOMFUNCTION_PRE SuVenirSkipUpgradeDirectory
!define MUI_PAGE_CUSTOMFUNCTION_SHOW SuVenirDirectoryShow
!if "${PRODUCTNAME}" == "SuWifi"
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE SuVenirDirectoryLeave
!endif
!insertmacro MUI_PAGE_DIRECTORY

Function SuVenirSkipUpgradeDirectory
  ${If} $SuVenirUpgradeDir != ""
    Abort
  ${EndIf}
  Call SkipIfPassive
FunctionEnd

Function SuVenirDirectoryShow
  !if "${STARTMENUFOLDER}" == ""
    SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
  !endif
  sukit_ui::BindPage directory $mui.DirectoryPage "$(destination)" "$(directoryText)"
FunctionEnd

; 6. Start menu shortcut page
Var AppStartMenuFolder
!if "${STARTMENUFOLDER}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !define MUI_STARTMENUPAGE_DEFAULTFOLDER "${STARTMENUFOLDER}"
!else
  !define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!endif
!define MUI_PAGE_CUSTOMFUNCTION_SHOW SuVenirStartMenuShow
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder
Function SuVenirStartMenuShow
  sukit_ui::BindPage menu $mui.StartMenuPage
FunctionEnd

; 7. Installation page
!define MUI_PAGE_HEADER_TEXT "$(installTitle)"
!define MUI_PAGE_HEADER_SUBTEXT "$(installSubtitle)"
!define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "$(finishTitle)"
!define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "$(installed)"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW SuVenirProgressShow
!insertmacro MUI_PAGE_INSTFILES
!insertmacro SuVenirProgress ""
!insertmacro SuVenirProgress "un."

; 8. Finish page
;
; Don't auto jump to finish page after installation page,
; because the installation page has useful info that can be used debug any issues with the installer.
!define MUI_FINISHPAGE_NOAUTOCLOSE
!define MUI_FINISHPAGE_TITLE "$(finishTitle)"
!define MUI_FINISHPAGE_TEXT "$(finishText)"
!define MUI_FINISHPAGE_TEXT_REBOOT "$(restartRequired)"
; Use show readme button in the finish page as a button create a desktop shortcut
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(createDesktop)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateOrUpdateDesktopShortcut
; Show run app after installation.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "$(launchApp)"
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!define MUI_PAGE_CUSTOMFUNCTION_SHOW SuVenirFinishShow
!insertmacro MUI_PAGE_FINISH

Function SuVenirFinishShow
  ${If} ${RebootFlag}
    sukit_ui::BindPage finish $mui.FinishPage "$(finishTitle)" "$(restartRequired)" "$(installed)" $mui.FinishPage.RebootNow $mui.FinishPage.RebootLater
  ${Else}
    sukit_ui::BindPage finish $mui.FinishPage "$(finishTitle)" "$(finishText)" "$(installed)" $mui.FinishPage.Run $mui.FinishPage.ShowReadme
  ${EndIf}
FunctionEnd

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller pages
!define MUI_PAGE_HEADER_TEXT "$(removeTitle)"
!define MUI_PAGE_HEADER_SUBTEXT "$(removeSubtitle)"
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(removeText)"
!define MUI_UNCONFIRMPAGE_TEXT_LOCATION "$(removeLocation)"
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
!insertmacro MUI_UNPAGE_CONFIRM

Function un.ConfirmShow
  StrCpy $DeleteAppDataCheckboxState 0
  StrCpy $DeleteAppDataCheckbox 0
  ${If} $UpdateMode != 1
  ${AndIf} $PassiveMode != 1
  ${AndIfNot} ${Silent}
    System::Call 'user32::CreateWindowExW(i 0, w "BUTTON", w "$(deleteAppData)", i ${__NSD_CheckBox_STYLE}, i 0, i 0, i 1, i 1, p $mui.UnConfirmPage, p 0, p 0, p 0) p.s'
    Pop $DeleteAppDataCheckbox
    ${If} $DeleteAppDataCheckbox != 0
      EnableWindow $DeleteAppDataCheckbox 0
      ShowWindow $DeleteAppDataCheckbox ${SW_HIDE}
    ${EndIf}
  ${EndIf}
  sukit_ui::BindPage confirm $mui.UnConfirmPage $DeleteAppDataCheckbox "$(removeText)" "$(removeLocation)" "$INSTDIR"
FunctionEnd

Function un.ConfirmLeave
  StrCpy $DeleteAppDataCheckboxState 0
  ${IfNot} ${Silent}
  ${AndIf} $PassiveMode != 1
  ${AndIf} $UpdateMode != 1
  ${AndIf} $DeleteAppDataCheckbox != 0
    System::Call 'user32::IsWindowEnabled(p $DeleteAppDataCheckbox) i.r0'
    ${If} $0 <> 0
      SendMessage $DeleteAppDataCheckbox ${BM_GETCHECK} 0 0 $0
      ${IfThen} $0 = ${BST_CHECKED} ${|} StrCpy $DeleteAppDataCheckboxState 1 ${|}
    ${EndIf}
  ${EndIf}
FunctionEnd

!define MUI_PAGE_HEADER_TEXT "$(removingTitle)"
!define MUI_PAGE_HEADER_SUBTEXT "$(removingSubtitle)"
!define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "$(removedTitle)"
!define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "$(removedSubtitle)"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.SuVenirProgressShow
!insertmacro MUI_UNPAGE_INSTFILES

{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

Function .onInit
  StrCpy $DeleteAppDataCheckboxState 0
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    ${If} $PassiveMode != 1
    ${AndIf} $UpdateMode != 1
      !insertmacro MUI_LANGDLL_DISPLAY
    ${EndIf}
  !endif

  !insertmacro SetContext

  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    !endif

    Call RestorePreviousInstallLocation
  ${EndIf}


  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif
  !if "${PRODUCTNAME}" == "SuWifi"
    Call SuVenirInitialDir
  !endif

  ; Abort downgrades if they are disabled, in the modes that skip the reinstall page choice:
  ; silent, passive and update
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    ; Compare with the same installation the reinstall page would: a WiX one first
    Call FindWixInstall
    ${If} $R6 != ""
      ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
    ${Else}
      ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    ${EndIf}
    nsis_tauri_utils::SemverCompare "${VERSION}" $R0
    Pop $R0
    ; If downgrading
    ${If} $R0 = -1
      ${If} ${Silent}
        System::Call 'kernel32::AttachConsole(i -1)i.r0'
        ${If} $0 <> 0
          System::Call 'kernel32::GetStdHandle(i -11)i.r0'
          System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)' ; set red color
          FileWrite $0 "$(silentDowngrades)"
        ${EndIf}
      ${Else}
        MessageBox MB_ICONSTOP "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif
FunctionEnd

Section WebView2
  ; Check if Webview2 is already installed and skip this section
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ; Webview2 installation
    ;
    ; Skip if updating
    ${If} $UpdateMode <> 1
      InitPluginsDir
      !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
        DetailPrint "$(webview2Downloading)"
        NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe"
        Pop $0
        ${If} $0 == "success"
          DetailPrint "$(webview2DownloadSuccess)"
        ${Else}
          DetailPrint "$(webview2DownloadError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
        StrCpy $6 "$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
        File "/oname=$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
        StrCpy $6 "$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
        File "/oname=$PLUGINSDIR\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
        StrCpy $6 "$PLUGINSDIR\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        Goto install_webview2
      !endif

      Goto webview2_done

      install_webview2:
        DetailPrint "$(installingWebview2)"
        ; $6 holds the path to the webview2 installer
        ClearErrors
        ExecWait '"$6" ${WEBVIEW2INSTALLERARGS} /install' $1
        ${IfThen} ${Errors} ${|} StrCpy $1 -1 ${|}
        ${If} $1 = 0
          DetailPrint "$(webview2InstallSuccess)"
        ${Else}
          DetailPrint "$(webview2InstallError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
      webview2_done:
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${If} $R0 = 1
        update_webview:
          DetailPrint "$(installingWebview2)"
          ${If} ${RunningX64}
            ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate" "path"
          ${Else}
            ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 == ""
            ReadRegStr $R1 HKCU "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 != ""
            ; Chromium updater docs: https://source.chromium.org/chromium/chromium/src/+/main:docs/updater/user_manual.md
            ; Modified from "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Microsoft EdgeWebView\ModifyPath"
            ExecWait `"$R1" /install appguid=${WEBVIEW2APPGUID}&needsadmin=true` $1
            ${If} $1 = 0
              DetailPrint "$(webview2InstallSuccess)"
            ${Else}
              ${If} ${Silent}
              ${OrIf} $PassiveMode = 1
                Abort "$(webview2AbortError)"
              ${EndIf}
              MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "$(webview2InstallError)" IDIGNORE ignore IDRETRY update_webview
              SetErrorLevel 2
              Quit
              ignore:
            ${EndIf}
          ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
SectionEnd

Section Install
  !if "${PRODUCTNAME}" == "SuWifi"
    !insertmacro SuVenirCheckServiceDir $INSTDIR Quit
    ${If} ${Errors}
      SetErrorLevel 2
      Abort
    ${EndIf}
  !endif
  ClearErrors
  SetOutPath $INSTDIR
  ${If} ${Errors}
    SetErrorLevel 2
    Abort
  ${EndIf}

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  ; Copy main executable
  AllowSkipFiles off
  ClearErrors
  File "${MAINBINARYSRCPATH}"

  ; Copy resources
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}

  ; Copy external binaries
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}

  WriteUninstaller "$INSTDIR\uninstall.exe"
  ${If} ${Errors}
    SetErrorLevel 2
    Abort
  ${EndIf}
  AllowSkipFiles on

  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0" "Open with ${PRODUCTNAME}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Save $INSTDIR in registry for future installations
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; Create start menu shortcut
  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    Call CreateOrUpdateStartMenuShortcut
  !insertmacro MUI_STARTMENU_WRITE_END

  ; Create desktop shortcut for silent and passive installers
  ; because finish page will be skipped
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  ; Auto close this page for passive mode
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function .onInstSuccess
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  StrCpy $DeleteAppDataCheckboxState 0
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
  ; MUI_UNGETLANGUAGE opens LangDLL when no saved preference exists.
  ReadRegStr $0 HKCU "${MANUPRODUCTKEY}" "Installer Language"
  ${If} $0 == ${LANG_SIMPCHINESE}
  ${OrIf} $0 == ${LANG_ENGLISH}
    StrCpy $LANGUAGE $0
  ${EndIf}
  !if "${PRODUCTNAME}" == "SuWifi"
    !insertmacro SuVenirCheckServiceDir $INSTDIR Abort
    ${IfThen} ${Errors} ${|} Abort ${|}
  !endif
FunctionEnd

Section Uninstall

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  Delete "$INSTDIR\${MAINBINARYNAME}.exe"
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    SetErrorLevel 2
    Abort
  ${EndIf}

  ; Delete resources
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  ; Delete external binaries
  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}
  !if "${PRODUCTNAME}" == "SuWifi"
    ${If} ${FileExists} "$INSTDIR\suwifi-service.exe"
      SetErrorLevel 2
      Abort
    ${EndIf}
  !endif

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}


  ; Delete uninstaller
  Delete "$INSTDIR\uninstall.exe"

  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    ; Remove start menu shortcut
    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs
  !if "${INSTALLMODE}" == "both"
    DeleteRegKey SHCTX "${UNINSTKEY}"
  !else if "${INSTALLMODE}" == "perMachine"
    DeleteRegKey HKLM "${UNINSTKEY}"
  !else
    DeleteRegKey HKCU "${UNINSTKEY}"
  !endif

  ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
  ; This ensures the program does not launch automatically after uninstallation if it exists.
  ; If it doesn't exist, it does nothing.
  ; We do this when not updating (to preserve the registry value on updates)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  ; Delete app data if the checkbox is selected
  ; and if not updating
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
  ${AndIf} $PassiveMode <> 1
  ${AndIfNot} ${Silent}
    ; Clear the install location $INSTDIR from registry
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    ; Clear the install language from registry
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    SetShellVarContext current
    RmDir /r "$APPDATA\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
    !if "${PRODUCTNAME}" == "SuWifi"
      Delete "$LOCALAPPDATA\SuWifi\ui.xml"
      RMDir "$LOCALAPPDATA\SuWifi"
    !endif
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $4 "" +2 0
    StrCpy $INSTDIR $4
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
