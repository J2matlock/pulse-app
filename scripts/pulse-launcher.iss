; pulse-launcher.iss — Inno Setup script for Pulse portable launcher
;
; Creates a single EXE that:
;   - First run: extracts the Electron app to .pulse-app/ next to itself, shows progress
;   - Subsequent runs: detects existing extraction, launches directly (~1 sec)
;   - Updates: detects version mismatch, re-extracts automatically
;
; Build with scripts/build-win.js so the stamp matches the packaged files.

; ── Configurable defines (passed from build script) ──────────────────────────

#ifndef AppVersion
  #define AppVersion "1.0.0-preview"
#endif

#ifndef PayloadHash
  #error "Build with scripts/build-win.js to provide PayloadHash"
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

; Never interrupt a restore or a quit backup. Only one launcher may unpack at once.
CloseApplications=no
SetupMutex=BaringaSoftPulseUnpacking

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

function HasAppFiles: Boolean;
var
  Resources: String;
begin
  Resources := GetAppDir + '\resources\';
  Result := FileExists(GetInnerExePath) and FileExists(Resources + 'app.asar') and
    FileExists(Resources + 'app.asar.unpacked\node_modules\better-sqlite3-multiple-ciphers\prebuilds\win32-x64.node') and
    FileExists(Resources + 'TERMS.txt') and FileExists(Resources + 'PRIVACY.txt');
end;

function IsAlreadyExtracted: Boolean;
var
  StoredVersion: AnsiString;
begin
  Result := False;
  if FileExists(GetVersionFilePath) and HasAppFiles then
  begin
    if LoadStringFromFile(GetVersionFilePath, StoredVersion) then
    begin
      if Trim(StoredVersion) = '{#AppVersion}-{#PayloadHash}' then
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

  if not Exec(ExePath, Args, LauncherDir, SW_SHOW, ewNoWait, ResultCode) then
  begin
    DeleteFile(GetVersionFilePath);
    MsgBox('Windows could not start Pulse. ' + SysErrorMessage(ResultCode) + #13#10 +
           'Open PULSE.exe again to unpack a fresh copy. Keep the PulseData folder in place.', mbError, MB_OK);
  end;
end;

// Probe only the executable we would replace. Windows denies write access to
// a running executable. Opening an existing file this way changes no bytes.
function CanReplaceApp: Boolean;
var
  Probe: TFileStream;
begin
  Result := True;
  if not FileExists(GetInnerExePath) then
    Exit;
  try
    Probe := TFileStream.Create(GetInnerExePath, fmOpenReadWrite or fmShareExclusive);
    Probe.Free;
  except
    Result := False;
  end;
end;

// ── Write-permission probe ────────────────────────────────────────────────

function IsDirWritable(Dir: String): Boolean;
var
  TestFile: String;
begin
  // Use this launcher's private temp folder name. Never replace an existing file.
  TestFile := Dir + '\.pulse-write-test-' + ExtractFileName(ExpandConstant('{tmp}'));
  Result := False;
  if FileExists(TestFile) then
    Exit;
  Result := SaveStringToFile(TestFile, 'test', False);
  if Result then
    DeleteFile(TestFile);
end;

function HasWritableDataLocation(AlreadyExtracted: Boolean): Boolean;
var
  LauncherDir, PulseDataDir: String;
begin
  LauncherDir := GetLauncherDir;
  PulseDataDir := LauncherDir + '\PulseData';
  // A writable parent does not mean we can save into an existing data folder.
  if DirExists(PulseDataDir) then
    Result := IsDirWritable(PulseDataDir) and (AlreadyExtracted or IsDirWritable(LauncherDir))
  else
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
      'Pulse cannot save files in ' + GetLauncherDir + ' or its PulseData folder.' + #13#10 + #13#10 +
      'Check the free space and folder permissions. If you move PULSE.exe, keep its PulseData folder beside it so your work opens.',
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
    Result := CanReplaceApp;
    if not Result then
      MsgBox('Pulse cannot replace its app files yet. Wait for any backup or restore to finish, then close Pulse.' + #13#10 +
             'If Pulse stays open in the background, right-click its icon near the clock and choose Quit.' + #13#10 +
             'Open PULSE.exe again. If this keeps happening, check that you can save files in this folder.', mbError, MB_OK);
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
    if not HasAppFiles then
    begin
      MsgBox('Some Pulse files are missing. Check that you have enough free space, then open PULSE.exe again.', mbError, MB_OK);
      Exit;
    end;
    SaveStringToFile(GetVersionFilePath, '{#AppVersion}-{#PayloadHash}', False);

    // Hide .pulse-app folder (Windows hidden attribute)
    Exec('cmd.exe', '/c attrib +h "' + GetAppDir + '"',
         '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

    // Launch the app
    LaunchApp;
  end;
end;
