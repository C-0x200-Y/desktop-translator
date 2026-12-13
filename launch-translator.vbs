Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = fso.BuildPath(appDir, "node_modules\electron\dist\electron.exe")

If fso.FileExists(electronExe) Then
  shell.CurrentDirectory = appDir
  shell.Run """" & electronExe & """ """ & appDir & """", 0, False
Else
  MsgBox "Electron binary not found. Please run npm install in " & appDir, 16, "Desktop Translator"
End If
