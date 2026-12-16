!ifndef BUILD_UNINSTALLER
!ifdef APP_64
Var jshowUpdateNonce
Var jshowUpdateParent
Var jshowUpdateStage
Var jshowUpdateBackup
Var jshowUpdateSignal
Var jshowUpdateProcess

!macro customHeader
  VIAddVersionKey /LANG=1033 "JshowUpdateProtocol" "JshowStagedUpdate-3a187918d4f640939a87aa5bf14fe2da"

Function JshowStageUpdate
  SetSilent silent

  # Validate the nonce before using it to name any file or directory.
  StrLen $0 $jshowUpdateNonce
  System::Call 'shlwapi::StrSpnW(w "$jshowUpdateNonce", w "0123456789abcdef") i.r1'
  ${If} $0 != 32
  ${OrIf} $1 != 32
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${StdUtils.GetParameter} $jshowUpdateParent "jshow-parent" "0"
  ${StdUtils.GetParameter} $R6 "jshow-install-dir" ""
  ReadRegStr $R7 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R6 == ""
    SetErrorLevel 2
    Quit
  ${ElseIf} $R6 == $R7
    # Machine-wide staging must inherit the security of Program Files. Never
    # consume prepared files from a user-writable cache in an elevated process.
    ${GetParent} "$R7" $R9
    ${If} $R9 != "$PROGRAMFILES64"
      SetErrorLevel 81
      Quit
    ${EndIf}
    ${IfNot} ${UAC_IsAdmin}
      !insertmacro UAC_RunElevated
      ${If} $0 == 0
      ${AndIf} $1 == 1
        SetErrorLevel $2
      ${Else}
        SetErrorLevel $0
      ${EndIf}
      Quit
    ${EndIf}
    SetShellVarContext all
  ${ElseIf} $R6 == $R8
    SetShellVarContext current
  ${Else}
    SetErrorLevel 81
    Quit
  ${EndIf}

  StrCpy $INSTDIR $R6
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
  IntOp $1 $0 & 0x400
  ${If} $0 == -1
  ${OrIf} $1 != 0
  ${OrIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    SetErrorLevel 81
    Quit
  ${EndIf}

  System::Call 'kernel32::OpenProcess(i 0x100000, i 0, i $jshowUpdateParent) p.s'
  Pop $jshowUpdateProcess
  ${If} $jshowUpdateProcess == 0
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $jshowUpdateStage "$INSTDIR.jshow-next-$jshowUpdateNonce"
  StrCpy $jshowUpdateBackup "$INSTDIR.jshow-previous-$jshowUpdateNonce"
  StrCpy $jshowUpdateSignal "$EXEDIR\jshow-update-$jshowUpdateNonce"
  System::Call 'kernel32::GetFileAttributesW(w "$jshowUpdateStage") i.r0'
  ${If} $0 != -1
    SetErrorLevel 2
    Quit
  ${EndIf}

  InitPluginsDir
  ClearErrors
  CreateDirectory "$jshowUpdateStage"
  IfErrors jshowStageFailed
  SetOutPath "$jshowUpdateStage"
  !ifdef COMPRESS
    SetCompress off
  !endif
  File /oname=$PLUGINSDIR\app-64.${COMPRESSION_METHOD} "${APP_64}"
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
  ClearErrors
  Nsis7z::Extract "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
  IfErrors jshowStageFailed
  File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
  IfErrors jshowStageFailed
  IfFileExists "$jshowUpdateStage\${APP_EXECUTABLE_FILENAME}" 0 jshowStageFailed
  IfFileExists "$jshowUpdateStage\resources\app.asar" 0 jshowStageFailed

  SetOutPath "$TEMP"
  IfFileExists "$jshowUpdateSignal.cancel" jshowStageFailed
  ClearErrors
  FileOpen $0 "$jshowUpdateStage\.jshow-ready" w
  IfErrors jshowStageFailed
  FileClose $0

  # The app authorizes activation after rechecking its restart guard. The
  # installer itself waits for the original process to release its files.
  jshowWaitForActivation:
    IfFileExists "$jshowUpdateSignal.cancel" jshowStageFailed
    IfFileExists "$jshowUpdateSignal.activate" jshowWaitForExit
    System::Call 'kernel32::WaitForSingleObject(p $jshowUpdateProcess, i 250) i.r0'
    StrCmp $0 258 jshowWaitForActivation
    IfFileExists "$jshowUpdateSignal.cancel" jshowStageFailed
    IfFileExists "$jshowUpdateSignal.activate" jshowWaitForExit jshowStageFailed

  jshowWaitForExit:
    System::Call 'kernel32::WaitForSingleObject(p $jshowUpdateProcess, i 15000) i.r0'
    StrCmp $0 0 0 jshowStageFailed
    System::Call 'kernel32::CloseHandle(p $jshowUpdateProcess)'
    Delete "$jshowUpdateStage\.jshow-ready"

    StrCpy $2 0
  jshowMoveOld:
    ClearErrors
    Rename "$INSTDIR" "$jshowUpdateBackup"
    IfErrors 0 jshowActivate
    IntOp $2 $2 + 1
    IntCmp $2 32 jshowReopenOld 0 jshowReopenOld
    Sleep 250
    Goto jshowMoveOld

  jshowActivate:
    ClearErrors
    Rename "$jshowUpdateStage" "$INSTDIR"
    IfErrors jshowRollBack
    WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion "${VERSION}"
    !ifdef ESTIMATED_SIZE
      WriteRegDWORD SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" EstimatedSize ${ESTIMATED_SIZE}
    !endif
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "--updated"
    SetShellVarContext current
    ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $0
    CreateDirectory "$0"
    System::Call 'kernel32::CopyFileW(w "$EXEPATH", w "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}", i 0)i'
    RMDir /r "$jshowUpdateBackup"
    !insertmacro quitSuccess

  jshowRollBack:
    ClearErrors
    Rename "$jshowUpdateBackup" "$INSTDIR"
    IfErrors jshowStageFailed

  jshowReopenOld:
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""

  jshowStageFailed:
    SetOutPath "$TEMP"
    RMDir /r "$jshowUpdateStage"
    SetErrorLevel 2
    Quit
FunctionEnd
!macroend
!endif
!endif

!macro customInit
  !ifndef BUILD_UNINSTALLER
    !ifdef APP_64
      ${StdUtils.GetParameter} $jshowUpdateNonce "jshow-stage" ""
      ${If} $jshowUpdateNonce != ""
        Call JshowStageUpdate
      ${EndIf}
    !endif

    # Earlier jshow updaters pass --updated without the /S switch.
    ${if} ${isUpdated}
      SetSilent silent
    ${endif}
  !endif
!macroend
