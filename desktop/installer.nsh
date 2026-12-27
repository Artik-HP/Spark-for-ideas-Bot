; The installer leaves a copy of itself for automatic updates. There are none, and the copy takes a hundred megabytes.
!macro customInstall
  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  RMDir "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
!macroend

; An update runs the old uninstaller too, with --updated: only a real removal ends the start together with Windows
; and the clicks on notifications (main.js registers them under this number).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    DeleteRegKey HKCU "Software\Classes\CLSID\{8E079982-27F2-42B3-862F-8CB8F8FDBD56}"
  ${endIf}
!macroend
