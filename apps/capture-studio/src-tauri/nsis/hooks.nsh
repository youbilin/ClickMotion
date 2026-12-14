!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\cvcap" "" "URL:ClickCapture Shotlist Protocol"
  WriteRegStr HKCU "Software\Classes\cvcap" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\cvcap\DefaultIcon" "" "$INSTDIR\ClickCapture.exe,0"
  WriteRegStr HKCU "Software\Classes\cvcap\shell\open\command" "" '"$INSTDIR\ClickCapture.exe" "%1"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\cvcap"
!macroend
