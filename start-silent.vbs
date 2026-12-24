Option Explicit
Dim shell, fso, appDir, marker, cmd, i, arg, quotedArgs

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)

If shell.Run("cmd.exe /c where node >nul 2>nul", 0, True) <> 0 Then
  MsgBox "Node.js 22 or newer is required.", 16, "Markdown Reader"
  WScript.Quit 1
End If

marker = fso.BuildPath(appDir, "node_modules\markdown-it\package.json")
If Not fso.FileExists(marker) Then
  MsgBox "Missing dependencies. Run npm ci or extract the offline dependency package first.", 16, "Markdown Reader"
  WScript.Quit 1
End If

quotedArgs = ""
For i = 0 To WScript.Arguments.Count - 1
  arg = Replace(WScript.Arguments.Item(i), """", """""")
  quotedArgs = quotedArgs & " """ & arg & """"
Next

cmd = "node """ & fso.BuildPath(appDir, "scripts\launcher.mjs") & """ start --background --open" & quotedArgs
shell.CurrentDirectory = appDir
shell.Run cmd, 0, False
