'====================================================================
' Create a Desktop shortcut for Buddy Desktop Pet.
' Double-click this script once; a shortcut will appear on the desktop.
'====================================================================
Option Explicit

Dim fso, shell, appDir, launcher, desktop, shortcutPath, lnk

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

appDir = fso.GetParentFolderName(WScript.ScriptFullName)

' Build non-ASCII file names with ChrW so this script stays pure ASCII
' (avoids encoding issues when WScript reads UTF-8 files as ANSI).
launcher = appDir & "\" & ChrW(&H542F) & ChrW(&H52A8) & "Buddy" & _
           ChrW(&H684C) & ChrW(&H5BA0) & ".vbs"

If Not fso.FileExists(launcher) Then
    MsgBox "Launcher not found: " & launcher, vbExclamation, "Error"
    WScript.Quit 1
End If

desktop = shell.SpecialFolders("Desktop")
shortcutPath = desktop & "\Buddy " & ChrW(&H684C) & ChrW(&H5BA0) & ".lnk"

Set lnk = shell.CreateShortcut(shortcutPath)
lnk.TargetPath = "wscript.exe"
lnk.Arguments = """" & launcher & """"
lnk.WorkingDirectory = appDir
lnk.Description = "WorkBuddy Desktop Pet"
lnk.IconLocation = appDir & "\node_modules\electron\dist\electron.exe,0"
lnk.Save

MsgBox "Desktop shortcut created successfully!" & vbCrLf & shortcutPath, _
       vbInformation, "Done"
