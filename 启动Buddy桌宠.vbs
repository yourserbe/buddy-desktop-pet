'====================================================================
' WorkBuddy Desktop Pet - Silent Launcher
' Double-click to start. No console window.
' Also clears ELECTRON_RUN_AS_NODE inherited from the host terminal.
'====================================================================
Option Explicit

Dim fso, shell, env, appDir, electronExe, cmdLine

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

appDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = appDir & "\node_modules\electron\dist\electron.exe"

If Not fso.FileExists(electronExe) Then
    MsgBox "Electron binary not found:" & vbCrLf & electronExe & vbCrLf & vbCrLf & _
           "Please run 'npm install' in the project folder first.", _
           vbExclamation, "Buddy Pet - Launch Failed"
    WScript.Quit 1
End If

' Remove the env var inherited from WorkBuddy's terminal, otherwise
' Electron starts in plain-Node mode and crashes with "protocol is undefined".
On Error Resume Next
Set env = shell.Environment("PROCESS")
env.Remove "ELECTRON_RUN_AS_NODE"
On Error GoTo 0

shell.CurrentDirectory = appDir
cmdLine = """" & electronExe & """ """ & appDir & """"
shell.Run cmdLine, 0, False
