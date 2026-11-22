; Adapted from deepseek-ai/deepseek-harness/apps/desktop/scripts/installer-directories.nsh.
!include "LogicLib.nsh"
!define HQHARNESS_DOCUMENTS_ROOT "HuaqingDesktop"
!if "${APP_ID}" == "app.hqharness.desktop"
  !define HQHARNESS_DOCUMENTS_APP "${HQHARNESS_DOCUMENTS_ROOT}\app"
!endif

Var dshFinalDirectory
Var dshNewDirectory
Var dshOldDirectory
Var dshOldMoved
Var dshNewMoved
Var dshInstallLog
!include "${__FILEDIR__}\installer-log.nsh"

; NSIS can leave the output empty when a directory does not yet exist.
; Prefer its long-name resolution and fall back to lexical normalization.
!macro dshNormalizeInstallPath REGISTER PATH
  StrCpy $${REGISTER} ""
  GetFullPathName $${REGISTER} "${PATH}"
  ${If} $${REGISTER} == ""
    System::Call 'kernel32::GetFullPathNameW(w "${PATH}", i ${NSIS_MAX_STRLEN}, w .${REGISTER}, p 0) i .r0'
    ${If} $0 == 0
    ${OrIf} $0 >= ${NSIS_MAX_STRLEN}
      StrCpy $${REGISTER} ""
    ${EndIf}
  ${EndIf}
  StrLen $0 $${REGISTER}
  ${While} $0 > 3
    StrCpy $0 $${REGISTER} 1 -1
    ${If} $0 != "\"
      ${ExitWhile}
    ${EndIf}
    StrCpy $${REGISTER} $${REGISTER} -1
    StrLen $0 $${REGISTER}
  ${EndWhile}
!macroend

!macro dshExtractPayload FILE
  nsExec::ExecToStack '"$PLUGINSDIR\dsh-7za.exe" x -y -bd -bb0 "-o$INSTDIR" "${FILE}"'
  Pop $R0
  Pop $R1
  ${If} $R0 != 0
    !insertmacro dshLog "extract failed: code=$R0"
    DetailPrint $R1
    Call dshRollbackDirectories
    SetErrorLevel 2
    Quit
  ${EndIf}
  !insertmacro dshLog "extract completed"
!macroend

; The transaction renames the entire install directory, including for /S /D=.
Function dshValidateInstallDirectory
  !insertmacro dshLog "directory check: target=$INSTDIR; documents=$DOCUMENTS"
  ${If} $DOCUMENTS != ""
    !insertmacro dshNormalizeInstallPath R1 "$DOCUMENTS\${HQHARNESS_DOCUMENTS_ROOT}"
    !insertmacro dshNormalizeInstallPath R2 "$INSTDIR"
    !insertmacro dshLog "normalized: target=$R2; workspace-root=$R1"
    ${If} $R1 == ""
    ${OrIf} $R2 == ""
      !insertmacro dshLog "directory rejected: path normalization failed"
      Goto unsafe
    ${EndIf}
    ${If} $R2 == $R1
      !insertmacro dshLog "directory rejected: target is the workspace root"
      Goto unsafe
    ${EndIf}
    StrCpy $R1 "$R1\default-workspace\"
    StrLen $R3 $R1
    StrCpy $R2 "$R2\" $R3
    ${If} $R2 == $R1
      !insertmacro dshLog "directory rejected: target is inside the default workspace"
      Goto unsafe
    ${EndIf}
  ${EndIf}
  IfFileExists "$INSTDIR\default-workspace\." 0 check_attributes
    !insertmacro dshLog "directory rejected: target contains a default-workspace folder"
    Goto unsafe
  check_attributes:
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i .r0'
  !insertmacro dshLog "target attributes: $0"
  ${If} $0 != -1
    IntOp $0 $0 & 0x400
    ${If} $0 != 0
      !insertmacro dshLog "directory rejected: target has the reparse-point attribute"
      Goto unsafe
    ${EndIf}
  ${EndIf}
  !insertmacro dshLog "directory accepted"
  Return

  unsafe:
    StrCpy $0 "Choose a program folder outside the default workspace."
    ${If} $LANGUAGE == 2052
      StrCpy $0 "请选择默认工作区之外的程序目录。"
    ${ElseIf} $LANGUAGE == 1028
      StrCpy $0 "請選擇預設工作區之外的程式目錄。"
    ${EndIf}
    DetailPrint $0
    ${If} $dshInstallLog != ""
      StrCpy $1 "Open the installation log?"
      ${If} $LANGUAGE == 2052
        StrCpy $1 "是否打开安装日志？"
      ${ElseIf} $LANGUAGE == 1028
        StrCpy $1 "是否開啟安裝日誌？"
      ${EndIf}
      MessageBox MB_ICONSTOP|MB_YESNO "$0$\r$\n$\r$\n$1" /SD IDNO IDNO +2
      Call dshOpenInstallLog
    ${Else}
      MessageBox MB_ICONSTOP|MB_OK "$0" /SD IDOK
    ${EndIf}
    SetErrorLevel 2
    Quit
FunctionEnd

!macro dshStageApplication
  Call dshInitInstallLog
  Call dshValidateInstallDirectory
  StrCpy $dshFinalDirectory $INSTDIR
  System::Call 'ole32::CoCreateGuid(g .r0) i .r1'
  ${If} $1 != 0
    !insertmacro dshLog "staging failed: could not allocate a staging name"
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $dshNewDirectory "$INSTDIR.new-$0"
  StrCpy $dshOldDirectory "$INSTDIR.old-$0"
  StrCpy $dshOldMoved ""
  StrCpy $dshNewMoved ""
  ClearErrors
  CreateDirectory $dshNewDirectory
  ${If} ${Errors}
    !insertmacro dshLog "staging failed: could not create $dshNewDirectory"
    SetErrorLevel 2
    Quit
  ${EndIf}
  !insertmacro dshLog "staging created: $dshNewDirectory"
  File /oname=$PLUGINSDIR\dsh-7za.exe "${DSH_SEVENZIP_PATH}"
  StrCpy $INSTDIR $dshNewDirectory
  SetOutPath $INSTDIR
  !insertmacro installApplicationFiles
  File /oname=7zip-installer-LICENSE.txt "${DSH_SEVENZIP_LICENSE_DIR}\LICENSE.txt"
  File /oname=7zip-installer-COPYING.txt "${DSH_SEVENZIP_LICENSE_DIR}\COPYING"
  !ifdef UNINSTALLER_ICON
    File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
  !endif
  StrCpy $INSTDIR $dshFinalDirectory
  SetOutPath $PLUGINSDIR
!macroend

Function .onGUIEnd
  Call dshCleanupDirectories
FunctionEnd

Function dshCleanupDirectories
  ${If} $dshFinalDirectory != ""
    Call dshRollbackDirectories
  ${EndIf}
FunctionEnd

; Rollback touches only this installer's unique staging and backup paths.
Function dshRollbackDirectories
  SetOutPath $PLUGINSDIR
  ${If} $dshNewMoved == "1"
    RMDir /r "\\?\$dshFinalDirectory"
    StrCpy $dshNewMoved ""
  ${EndIf}
  ${If} $dshOldMoved == "1"
    ClearErrors
    Rename $dshOldDirectory $dshFinalDirectory
    ${If} ${Errors}
      !insertmacro dshLog "rollback failed: old application retained at $dshOldDirectory"
      DetailPrint "Old application retained at $dshOldDirectory"
      Return
    ${EndIf}
    !insertmacro dshLog "rollback restored the existing application"
    StrCpy $dshOldMoved ""
  ${EndIf}
  ${If} $dshNewDirectory != ""
    RMDir /r "\\?\$dshNewDirectory"
  ${EndIf}
  StrCpy $INSTDIR $dshFinalDirectory
FunctionEnd

Function dshPromoteDirectories
  ; SetOutPath keeps a directory handle open. Release it before either rename.
  SetOutPath $PLUGINSDIR
  ClearErrors
  ${If} ${FileExists} "$dshFinalDirectory\*.*"
    Rename $dshFinalDirectory $dshOldDirectory
    ${If} ${Errors}
      !insertmacro dshLog "promotion failed: existing application could not be moved"
      Call dshRollbackDirectories
      SetErrors
      Return
    ${EndIf}
    StrCpy $dshOldMoved "1"
  ${Else}
    RMDir $dshFinalDirectory
  ${EndIf}
  ClearErrors
  Rename $dshNewDirectory $dshFinalDirectory
  ${If} ${Errors}
    !insertmacro dshLog "promotion failed: staging directory could not be moved into place"
    Call dshRollbackDirectories
    SetErrors
    Return
  ${EndIf}
  StrCpy $dshNewMoved "1"
  SetOutPath $dshFinalDirectory
  !insertmacro dshLog "promoted application directory"
  ClearErrors
FunctionEnd

!macro dshFinishDirectories
  StrCpy $dshNewMoved ""
  ${If} $dshOldMoved == "1"
    RMDir /r "\\?\$dshOldDirectory"
    StrCpy $dshOldMoved ""
  ${EndIf}
  !insertmacro dshLog "installation completed: $dshFinalDirectory"
!macroend
