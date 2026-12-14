!macro NSIS_HOOK_POSTINSTALL
  ; sherpa-onnx-sys places its shared runtime beside the compiled executable.
  !searchreplace ASR_BINDIR "${MAINBINARYSRCPATH}" "${MAINBINARYNAME}.exe" ""
  SetOutPath "$INSTDIR"
  File "${ASR_BINDIR}onnxruntime.dll"
  File "${ASR_BINDIR}onnxruntime_providers_shared.dll"
  File "${ASR_BINDIR}sherpa-onnx-c-api.dll"
  WriteRegStr HKCU "Software\Classes\cvcap" "" "URL:ClickCapture Shotlist Protocol"
  WriteRegStr HKCU "Software\Classes\cvcap" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\cvcap\DefaultIcon" "" "$INSTDIR\ClickCapture.exe,0"
  WriteRegStr HKCU "Software\Classes\cvcap\shell\open\command" "" '"$INSTDIR\ClickCapture.exe" "%1"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$INSTDIR\sherpa-onnx-c-api.dll"
  Delete "$INSTDIR\onnxruntime_providers_shared.dll"
  Delete "$INSTDIR\onnxruntime.dll"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\cvcap"
!macroend
