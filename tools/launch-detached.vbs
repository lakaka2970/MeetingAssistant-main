' Detached launcher for start.bat / tools\start-check.ps1.
'
' Why this exists: a process started from the launcher's console (Start-Process
' included) stays attached to it, so the black window never closes and closing
' it takes the app down with it. wscript.exe is a GUI host with NO console, so
' anything it starts has no console to inherit and no tie to that window.
'
' Usage: wscript.exe //nologo launch-detached.vbs "<electron.exe>" "<repoRoot>"
' ASCII only on purpose (same reason as start.bat).
Option Explicit

Dim sh, exe, cwd, cmd
Set sh = CreateObject("WScript.Shell")

If WScript.Arguments.Count < 2 Then
  WScript.StdErr.WriteLine "launch-detached: need <electron.exe> <repoRoot>"
  WScript.Quit 2
End If

exe = WScript.Arguments(0)
cwd = WScript.Arguments(1)

' electron.exe runs as plain Node when this leaks in; the launcher clears it in
' its own process, and this keeps the guarantee for the detached child too.
On Error Resume Next
sh.Environment("PROCESS").Remove "ELECTRON_RUN_AS_NODE"
sh.CurrentDirectory = cwd
On Error GoTo 0

cmd = """" & exe & """ ."
' 0 = hidden window style, False = do not wait: we return immediately and the
' app outlives this process (and the console that spawned it).
sh.Run cmd, 0, False
