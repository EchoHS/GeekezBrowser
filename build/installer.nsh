!macro customInit
  Push $R0
  Push $R1
  Push $R2

  # Preserve bundled components before the previous NSIS uninstaller runs.
  ReadRegStr $R0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R0 == ""
    ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${EndIf}
  ${If} $R0 != ""
    SetShellVarContext current
    StrCpy $R1 "$APPDATA\${APP_PACKAGE_NAME}\runtime-import"
    StrCpy $R2 "$R1-stage"
    ${IfNot} ${FileExists} "$R1\*.*"
      ${If} ${FileExists} "$R0\resources\puppeteer\chrome\*.*"
      ${OrIf} ${FileExists} "$R0\resources\bin\*.*"
        RMDir /r "$R2"
        CreateDirectory "$R2\puppeteer"
        CreateDirectory "$R2\bin"
        ClearErrors
        ${If} ${FileExists} "$R0\resources\puppeteer\chrome\*.*"
          CopyFiles /SILENT "$R0\resources\puppeteer\*.*" "$R2\puppeteer"
        ${EndIf}
        ${IfNot} ${Errors}
          ${If} ${FileExists} "$R0\resources\bin\*.*"
            CopyFiles /SILENT "$R0\resources\bin\*.*" "$R2\bin"
          ${EndIf}
        ${EndIf}
        ${IfNot} ${Errors}
          Rename "$R2" "$R1"
        ${EndIf}
        RMDir /r "$R2"
      ${EndIf}
    ${EndIf}
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  ${EndIf}

  Pop $R2
  Pop $R1
  Pop $R0
!macroend
