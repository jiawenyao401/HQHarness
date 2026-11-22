!macro dshLog MESSAGE
  Push "${MESSAGE}"
  Call dshWriteInstallLog
!macroend

Function dshInitInstallLog
  StrCpy $dshInstallLog ""
  CreateDirectory "$TEMP\HuaqingDesktop\InstallerLogs"
  System::Call 'ole32::CoCreateGuid(g .r0) i .r1'
  ${If} $1 != 0
    Return
  ${EndIf}

  StrCpy $dshInstallLog "$TEMP\HuaqingDesktop\InstallerLogs\install-$0.log"
  ClearErrors
  FileOpen $1 "$dshInstallLog" w
  ${If} ${Errors}
    StrCpy $dshInstallLog ""
    ClearErrors
    Return
  ${EndIf}
  FileWriteUTF16LE /BOM $1 "Huaqing Desktop ${VERSION} installer$\r$\n"
  FileClose $1
  DetailPrint "Installation log: $dshInstallLog"
  ClearErrors
FunctionEnd

Function dshWriteInstallLog
  ; Keep the caller's registers and error flag, including a failed rename.
  Exch $0
  Push $1
  Push $2
  StrCpy $2 0
  ${If} ${Errors}
    StrCpy $2 1
  ${EndIf}
  ${If} $dshInstallLog != ""
    ClearErrors
    FileOpen $1 "$dshInstallLog" a
    ${IfNot} ${Errors}
      FileSeek $1 0 END
      FileWriteUTF16LE $1 "$0$\r$\n"
      FileClose $1
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${If} $2 == 1
    SetErrors
  ${EndIf}
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function dshOpenInstallLog
  ${If} $dshInstallLog != ""
    Exec '"$SYSDIR\notepad.exe" "$dshInstallLog"'
  ${EndIf}
FunctionEnd
