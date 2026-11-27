!macro customInstall
  ${If} ${FileExists} "$newDesktopLink"
    Delete "$newDesktopLink"
    CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\trashvoid-blackhole.ico" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${EndIf}

  ${If} ${FileExists} "$newStartMenuLink"
    Delete "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\trashvoid-blackhole.ico" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${EndIf}

  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'

  ; Register the read-only MFT fast-scan scheduled task once during elevated install
  ; so whole-drive scans run without UAC prompts afterwards.
  nsExec::ExecToLog 'powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$$a = New-ScheduledTaskAction -Execute \"$INSTDIR\TrashVoid.exe\" -Argument \"--tv-mft-job-default\"; $$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30); Register-ScheduledTask -TaskName \"TrashVoid Fast Scan\" -Action $$a -Settings $$s -RunLevel Highest -Force | Out-Null"'
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "TrashVoid Fast Scan" /F'
!macroend
