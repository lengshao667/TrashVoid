!macro customWelcomePage
  Page custom TrashVoidNoticePageCreate
  Function TrashVoidNoticePageCreate
    ${If} ${UAC_IsInnerInstance}
    ${OrIf} ${Silent}
      Abort
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "安装前说明" "点击「下一步」将请求管理员权限，请先了解本次安装的全部事项"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    nsDialogs::CreateControl EDIT ${DEFAULT_STYLES}|${WS_VSCROLL}|${ES_MULTILINE}|${ES_READONLY} ${WS_EX_CLIENTEDGE} 0u 0u 100% 100% "欢迎安装 TrashVoid（免费开源的 Windows 磁盘清理与空间管理助手）。$\r$\n$\r$\n点击「下一步」后，Windows 将弹出管理员权限确认（UAC）。在此提前向你说明本次安装的全部操作：$\r$\n$\r$\n1. 写入程序与快捷方式：将文件安装到你稍后选择的目录（默认 C:\Program Files\TrashVoid，可改到其他盘），并创建桌面与开始菜单快捷方式。$\r$\n2. 注册只读快速扫描任务：一次性创建名为「TrashVoid Fast Scan」的只读计划任务，仅用于加速全盘扫描、避免日后扫描反复弹权限框；不会自动删除任何文件，也不会上传你的数据。$\r$\n3. 保持克制透明：无捆绑软件、不修改系统或浏览器主页；开机自启、定期审查与后台磁盘监管均默认关闭，仅在你于软件「设置」中手动开启后才会生效。$\r$\n4. 卸载干净：通过系统卸载 TrashVoid 时，会自动删除程序目录、快捷方式并同步移除「TrashVoid Fast Scan」计划任务。个人配置保存在 %APPDATA%\trashvoid-app，如需彻底清除可手动删除。$\r$\n$\r$\n本项目基于 GPL-3.0 协议开源，可随时在 GitHub 查阅源码或核对发布页 SHA256 校验值。"
    Pop $1

    GetDlgItem $2 $HWNDPARENT 1
    ${IfNot} ${UAC_IsAdmin}
      SendMessage $2 ${BCM_SETSHIELD} 0 1
    ${EndIf}
    SendMessage $1 0x00B1 -1 0
    SendMessage $HWNDPARENT 0x0028 $2 1

    nsDialogs::Show
  FunctionEnd
!macroend

!macro customInstallMode
  StrCpy $isForceMachineInstall "1"
!macroend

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
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$$a = New-ScheduledTaskAction -Execute \"$INSTDIR\TrashVoid.exe\" -Argument \"--tv-mft-job-default\"; $$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30); Register-ScheduledTask -TaskName \"TrashVoid Fast Scan\" -Action $$a -Settings $$s -RunLevel Highest -Force | Out-Null"'
!macroend

!macro customUnInstall
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "TrashVoid Fast Scan" /F'
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "TrashVoid Safe Cleanup" /F'
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "Get-ScheduledTask -TaskName ''TrashVoid-Monitor-*'' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$$false"'
!macroend