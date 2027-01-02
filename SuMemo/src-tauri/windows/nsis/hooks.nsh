!addplugindir /x86-unicode "${__FILEDIR__}"
!define SUKIT_ASSETS "${__FILEDIR__}"
!define MUI_UI "${__FILEDIR__}\sukit-modern.exe"
!define MUI_UI_HEADERIMAGE "${__FILEDIR__}\sukit-modern-headerbmp.exe"
!define MUI_BGCOLOR "F6F3EC"
!define MUI_TEXTCOLOR "1C1917"
!define MUI_INSTFILESPAGE_COLORS "26221F F3F0E8"
!define MUI_CUSTOMFUNCTION_GUIINIT SuVenirGUIInit
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.SuVenirGUIInit
SetFont "Microsoft YaHei UI" 9
ShowInstDetails show
ShowUninstDetails show

!macro SuVenirOuter prefix
Function ${prefix}SuVenirGUIInit
  InitPluginsDir
  File "/oname=$PLUGINSDIR\app-icon.png" "${SUKIT_ASSETS}\app-icon.png"
  !if "${prefix}" == "un."
    sukit_ui::Init uninstall "$PLUGINSDIR\app-icon.png" "${PRODUCTNAME}" "v${VERSION}" "$(productPurpose)" "$(uninstallCaption)" "$(stepConfirm)" "$(stepRemove)"
  !else
    sukit_ui::Init install "$PLUGINSDIR\app-icon.png" "${PRODUCTNAME}" "v${VERSION}" "$(productPurpose)" "$(setupCaption)" "$(stepWelcome)" "$(stepConfigure)" "$(stepInstall)" "$(stepFinish)"
  !endif
FunctionEnd
!macroend

!macro SuVenirProgress prefix
Function ${prefix}SuVenirProgressShow
  sukit_ui::BindPage progress $mui.InstFilesPage
FunctionEnd
!macroend
