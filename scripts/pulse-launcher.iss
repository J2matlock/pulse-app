; pulse-launcher.iss — Inno Setup script for Pulse portable launcher
;
; Creates a single EXE that:
;   - First run: extracts the Electron app to .pulse-app/ next to itself, shows progress
;   - Subsequent runs: detects existing extraction, launches directly (~1 sec)
;   - Updates: detects version mismatch, re-extracts automatically
;
; Build: ISCC /DAppVersion=1.0.0 /DSourcePath=...\win-unpacked pulse-launcher.iss

; ── Configurable defines (passed from build script) ──────────────────────────

#ifndef AppVersion
  #define AppVersion "1.0.0-preview"
#endif

#ifndef SourcePath
  #define SourcePath "..\dist\win-unpacked"
#endif

#ifndef OutputDir
  #define OutputDir "..\dist"
#endif

#ifndef IconPath
  #define IconPath "..\build\icon.ico"
#endif

; Windows' version resource takes only numbers (a.b.c.d); build-win.js passes
; one made from AppVersion without any pre-release part
#ifndef AppNumericVersion
  #define AppNumericVersion "1.0.0.0"
#endif

#ifndef AppProductName
  #define AppProductName "Pulse by BaringaSoft"
#endif

#ifndef AppPublisher
  #define AppPublisher "BaringaSoft"
#endif

#ifndef AppCopyright
  #define AppCopyright ""
#endif

; ── Setup configuration ──────────────────────────────────────────────────────

[Setup]
AppName={#AppProductName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
AppCopyright={#AppCopyright}
DefaultDirName={src}\.pulse-app
PrivilegesRequired=lowest

; Fully portable — no uninstaller, no registry, no Start Menu
Uninstallable=no
CreateUninstallRegKey=no
DisableProgramGroupPage=yes

; Skip all wizard pages — go straight to extraction progress bar. Inno still
; shows the Ready page when no page comes before it (DisableReadyPage is ignored
; then), so CurPageChanged below moves past it without a click.
DisableWelcomePage=yes
DisableDirPage=yes
DisableReadyPage=yes
DisableFinishedPage=yes

; Branding
WizardStyle=modern
SetupIconFile={#IconPath}

; What Explorer shows under PULSE.exe → Properties → Details. It is the app's
; portable launcher, not an installer, so the description doesn't say "Setup".
VersionInfoVersion={#AppNumericVersion}
VersionInfoTextVersion={#AppVersion}
VersionInfoProductName={#AppProductName}
VersionInfoProductVersion={#AppNumericVersion}
VersionInfoProductTextVersion={#AppVersion}
VersionInfoCompany={#AppPublisher}
VersionInfoCopyright={#AppCopyright}
VersionInfoDescription={#AppProductName}
VersionInfoOriginalFileName=PULSE.exe

; Output
OutputBaseFilename=PULSE
OutputDir={#OutputDir}

; Close running instance before extracting (Restart Manager API)
CloseApplications=force

; Compression
Compression=lzma2/ultra64
SolidCompression=yes


; ── Customize the "Installing" page text ─────────────────────────────────────

[Messages]
SetupWindowTitle=Pulse by BaringaSoft
WizardInstalling=Unpacking Pulse
InstallingLabel=Setting up Pulse...
; The file being unpacked shows on its own line; this message takes no %1
StatusExtractFiles=Unpacking files...
ExitSetupTitle=Stop unpacking Pulse?
ExitSetupMessage=Pulse isn't ready yet. If you stop now, it unpacks again the next time you open PULSE.exe.%n%nStop now?

; ── Files to pack ────────────────────────────────────────────────────────────

[InstallDelete]
; Clear out the old version's app files so nothing removed since then lingers.
; {app} is the hidden .pulse-app folder; PulseData (next to PULSE.exe) is untouched.
Type: filesandordirs; Name: "{app}\resources"
Type: filesandordirs; Name: "{app}\locales"

[Files]
Source: "{#SourcePath}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

; ── Pascal code: extract-once logic + launcher ───────────────────────────────

[Code]

// Windows API — set env var so child process inherits it
function SetEnvironmentVariableW(lpName, lpValue: String): BOOL;
  external 'SetEnvironmentVariableW@kernel32.dll stdcall';

// ── Path helpers ──────────────────────────────────────────────────────────

function GetLauncherDir: String;
begin
  // {src} = directory containing this setup EXE
  Result := ExpandConstant('{src}');
end;

function GetAppDir: String;
begin
  Result := GetLauncherDir + '\.pulse-app';
end;

function GetVersionFilePath: String;
begin
  Result := GetAppDir + '\.version';
end;

function GetInnerExePath: String;
begin
  Result := GetAppDir + '\Pulse by BaringaSoft.exe';
end;

// ── Version check ─────────────────────────────────────────────────────────

function IsAlreadyExtracted: Boolean;
var
  StoredVersion: AnsiString;
begin
  Result := False;
  if FileExists(GetVersionFilePath) and FileExists(GetInnerExePath) then
  begin
    if LoadStringFromFile(GetVersionFilePath, StoredVersion) then
    begin
      if Trim(StoredVersion) = '{#AppVersion}' then
        Result := True;
    end;
  end;
end;

// ── Collect non-Inno command line args (for .pulse file association) ───────

function GetAppArgs: String;
var
  I: Integer;
  Arg: String;
begin
  Result := '';
  for I := 1 to ParamCount do
  begin
    Arg := ParamStr(I);
    // Skip Inno Setup's own args (start with /)
    if (Length(Arg) > 0) and (Arg[1] <> '/') then
    begin
      if Result <> '' then
        Result := Result + ' ';
      Result := Result + '"' + Arg + '"';
    end;
  end;
end;

// ── Launch the real Electron app ──────────────────────────────────────────

procedure LaunchApp;
var
  ExePath, LauncherDir, Args: String;
  ResultCode: Integer;
begin
  ExePath := GetInnerExePath;
  LauncherDir := GetLauncherDir;
  Args := GetAppArgs;

  // Set PORTABLE_EXECUTABLE_DIR and PORTABLE_EXECUTABLE_FILE so Electron's
  // getPortableDataDir() finds PulseData/ next to the launcher (not next to the inner EXE)
  SetEnvironmentVariableW('PORTABLE_EXECUTABLE_DIR', LauncherDir);
  SetEnvironmentVariableW('PORTABLE_EXECUTABLE_FILE', ExpandConstant('{srcexe}'));

  Exec(ExePath, Args, LauncherDir, SW_SHOW, ewNoWait, ResultCode);
end;

// ── Close running instance before extraction ─────────────────────────────

function IsPulseRunning: Boolean;
var
  ResultCode: Integer;
begin
  // findstr exits 0 only when tasklist lists the process
  Result := Exec(ExpandConstant('{cmd}'),
       '/C %SystemRoot%\System32\tasklist.exe /NH /FI "IMAGENAME eq Pulse by BaringaSoft.exe" | %SystemRoot%\System32\findstr.exe /I /C:"Pulse by BaringaSoft.exe" >NUL',
       '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
end;

procedure CloseRunningInstance;
var
  ResultCode, Waited: Integer;
begin
  if not IsPulseRunning then
    Exit;
  // Ask first: taskkill without /F sends the window a normal close, so Pulse
  // saves edits still being typed and makes its quit backup.
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM "Pulse by BaringaSoft.exe"',
       '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Waited := 0;
  while IsPulseRunning and (Waited < 20000) do
  begin
    Sleep(500);
    Waited := Waited + 500;
  end;
  // Still running after 20 seconds (stuck, or kept open in the background):
  // force it so the files can be replaced. /T = child processes too.
  if IsPulseRunning then
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM "Pulse by BaringaSoft.exe" /T',
         '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  // Brief pause to let Windows release file locks
  Sleep(500);
end;

// ── Write-permission probe ────────────────────────────────────────────────

function IsDirWritable(Dir: String): Boolean;
var
  TestFile: String;
begin
  TestFile := Dir + '\.pulse-write-test';
  Result := SaveStringToFile(TestFile, 'test', False);
  if Result then
    DeleteFile(TestFile);
end;

function HasWritableDataLocation(AlreadyExtracted: Boolean): Boolean;
var
  LauncherDir, PulseDataDir: String;
begin
  LauncherDir := GetLauncherDir;
  if AlreadyExtracted then
  begin
    PulseDataDir := LauncherDir + '\PulseData';
    if DirExists(PulseDataDir) and IsDirWritable(PulseDataDir) then
    begin
      Result := True;
      Exit;
    end;
  end;
  Result := IsDirWritable(LauncherDir);
end;

// ── Entry point: decide whether to extract or just launch ─────────────────

function InitializeSetup: Boolean;
var
  Extracted: Boolean;
begin
  Extracted := IsAlreadyExtracted;
  if not HasWritableDataLocation(Extracted) then
  begin
    MsgBox(
      'Pulse cannot save data in this folder (' + GetLauncherDir + ') because it is not writable.' + #13#10 + #13#10 +
      'Please move PULSE.exe to a writable folder such as your Desktop or C:\Pulse, and run it again.',
      mbError, MB_OK
    );
    Result := False;
    Exit;
  end;

  if Extracted then
  begin
    // Version matches — launch directly, skip extraction
    LaunchApp;
    Result := False;
  end
  else
  begin
    // Version update — close the running instance before extraction
    CloseRunningInstance;
    Result := True;
  end;
end;

// ── No "Ready to Install" page: go straight to unpacking ──────────────────

const
  BM_CLICK = $00F5;

procedure CurPageChanged(CurPageID: Integer);
begin
  // The wizard isn't on screen yet when its first page is chosen, so a direct
  // OnClick here does nothing; a posted click runs as soon as it is shown
  if CurPageID = wpReady then
    PostMessage(WizardForm.NextButton.Handle, BM_CLICK, 0, 0);
end;

// ── Post-extraction: stamp version, hide folder, launch ───────────────────

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
begin
  // Unpacking starts: forget the old stamp first, so an unpacking that is
  // cancelled or cut short is never taken for a finished one next time
  if CurStep = ssInstall then
    DeleteFile(GetVersionFilePath);

  if CurStep = ssPostInstall then
  begin
    // Write version stamp so subsequent launches skip extraction
    SaveStringToFile(GetVersionFilePath, '{#AppVersion}', False);

    // Hide .pulse-app folder (Windows hidden attribute)
    Exec('cmd.exe', '/c attrib +h "' + GetAppDir + '"',
         '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

    // Launch the app
    LaunchApp;
  end;
end;
