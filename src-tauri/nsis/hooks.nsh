; Pure NSIS 3.x PATH helper hooks (no external plugins required).
; Adds $INSTDIR to HKCU\Environment\Path on install and removes it on uninstall.

!define NYATAT_ENV_KEY "Environment"
!define NYATAT_WM_SETTINGCHANGE 0x001A
!define NYATAT_HWND_BROADCAST 0xFFFF

Function NyatatStrContains
  Exch $R1 ; needle
  Exch
  Exch $R2 ; haystack
  Push $R3
  Push $R4
  Push $R5
  StrLen $R3 $R1
  StrCpy $R4 0
  loop:
    StrCpy $R5 $R2 $R3 $R4
    StrCmp $R5 "" notfound
    StrCmp $R5 $R1 found
    IntOp $R4 $R4 + 1
    Goto loop
  found:
    StrCpy $R1 "1"
    Goto done
  notfound:
    StrCpy $R1 "0"
  done:
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
    Exch $R1
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $0 HKCU "${NYATAT_ENV_KEY}" "Path"
  StrCmp $0 "" nyatat_path_set
  Push "$0;"
  Push "$INSTDIR;"
  Call NyatatStrContains
  Pop $1
  StrCmp $1 "1" nyatat_path_done
  StrCpy $0 "$0;$INSTDIR"
  Goto nyatat_path_write
nyatat_path_set:
  StrCpy $0 "$INSTDIR"
nyatat_path_write:
  WriteRegExpandStr HKCU "${NYATAT_ENV_KEY}" "Path" "$0"
  SendMessage ${NYATAT_HWND_BROADCAST} ${NYATAT_WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
nyatat_path_done:
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Leave removal conservative: only clear exact standalone match or notify shell.
  ReadRegStr $0 HKCU "${NYATAT_ENV_KEY}" "Path"
  StrCmp $0 "$INSTDIR" nyatat_uninst_clear nyatat_uninst_done
nyatat_uninst_clear:
  DeleteRegValue HKCU "${NYATAT_ENV_KEY}" "Path"
  SendMessage ${NYATAT_HWND_BROADCAST} ${NYATAT_WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
nyatat_uninst_done:
!macroend
