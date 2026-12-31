; Changes to electron-builder's Windows installer. It normally starts hidden PowerShell and cmd windows to see whether Tavrix is
; open, and copies the previous uninstaller to a temporary folder to run it there. Security software (Sophos "Lockdown") blocks
; installers that do that, so here the installer does both jobs itself and starts no other program.

; Is the copy in $INSTDIR running? A running .exe cannot be opened for writing. The process list is asked too, because a folder
; we may not write to would look the same. Result in $R0: 1 = running.
!macro tavrixIsRunning
  StrCpy $R0 0
  ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ClearErrors
    FileOpen $R1 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
    ${if} ${Errors}
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R1
      ${if} $R1 == 0
        StrCpy $R0 1
      ${endIf}
    ${else}
      FileClose $R1
    ${endIf}
    ClearErrors
  ${endIf}
!macroend

; Ask the app to close, as clicking its X does (so it can still ask about unsaved files), and wait up to 8 seconds.
!macro tavrixClose
  ${nsProcess::CloseProcess} "${APP_EXECUTABLE_FILENAME}" $R1
  StrCpy $R2 0
  ${do}
    Sleep 500
    IntOp $R2 $R2 + 1
    !insertmacro tavrixIsRunning
    ${if} $R0 == 0
      ${break}
    ${endIf}
  ${loopUntil} $R2 >= 16
!macroend

!macro customCheckAppRunning
  !insertmacro tavrixIsRunning
  ${if} $R0 == 1
    ${ifNot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK +2
      Quit
    ${endIf}
    DetailPrint "$(appClosing)"
    ${do}
      !insertmacro tavrixClose
      ${if} $R0 == 0
        ${break}
      ${endIf}
      ${if} ${Silent}
        ${nsProcess::KillProcess} "${APP_EXECUTABLE_FILENAME}" $R1
        Sleep 1000
        ${break}
      ${endIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" IDRETRY +2
      Quit
    ${loop}
  ${endIf}

  !ifndef BUILD_UNINSTALLER
    ; Updating in the same folder: replace the files here instead of running the previous version's uninstaller. Without its
    ; registry value the standard script skips that step, and it writes a new value once the files are in place. For any other
    ; folder the previous uninstaller still runs, so no second copy is left behind.
    ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R1 == $INSTDIR
    ${andIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${andIf} ${FileExists} "$INSTDIR\resources\app.asar"
      RMDir /r "$INSTDIR\resources"
      RMDir /r "$INSTDIR\locales"
      DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
      !ifdef UNINSTALL_REGISTRY_KEY_2
        DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
      !endif
    ${endIf}
    ClearErrors
  !endif
!macroend
