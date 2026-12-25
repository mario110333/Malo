#ifndef AppVersion
  #error AppVersion required
#endif
#ifndef ExecutableSHA256
  #error ExecutableSHA256 required
#endif
#ifndef AssociationRegistry
  #error AssociationRegistry required; generate from shell-integration.json
#endif
[Setup]
AppId={{E74411A5-5A7B-4966-AF32-8EF915881E60}
AppName=Malo
AppVersion={#AppVersion}
VersionInfoVersion={#AppVersion}.0
AppPublisher=malioe
AppCopyright=Copyright (C) malioe
DefaultDirName={autopf}\Malo Preview
UsePreviousAppDir=yes
DefaultGroupName=Malo Preview
UsePreviousGroup=no
DisableProgramGroupPage=yes
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=commandline
Uninstallable=KeepUninstaller
CreateUninstallRegKey=not IsolatedInstall
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.18362
OutputDir=..\..\output\installers
OutputBaseFilename=Malo-{#AppVersion}-Setup-x64
SetupIconFile=..\assets\Malo.ico
UninstallDisplayIcon={app}\Malo.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
RestartApplications=no
AppMutex={code:InstallationMutex}
UninstallDisplayName=Malo Preview
ChangesAssociations=yes
UninstallLogging=yes
[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"
[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
[Files]
Source: "{#PayloadDir}\*"; Excludes: "Malo.exe"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#PayloadDir}\Malo.exe"; DestDir: "{app}"; Flags: ignoreversion; Check: not IsolatedInstall
Source: "{#PayloadDir}\Malo.exe"; DestDir: "{app}"; DestName: "Malo-Trial.exe"; Flags: ignoreversion; Check: IsolatedInstall
Source: "{#AssetList}"; DestDir: "{app}"; DestName: "malo-preview.assets"; Flags: ignoreversion; Check: KeepUninstaller
Source: "{#Bootstrapper}"; DestName: "MicrosoftEdgeWebview2Setup.exe"; Flags: dontcopy
[Icons]
Name: "{group}\Malo Preview"; Filename: "{app}\Malo.exe"; IconFilename: "{app}\Malo.ico"; IconIndex: 0; Check: not IsolatedInstall
Name: "{autodesktop}\Malo Preview"; Filename: "{app}\Malo.exe"; IconFilename: "{app}\Malo.ico"; IconIndex: 0; Tasks: desktopicon; Check: not IsolatedInstall
[Code]
function IsolatedInstall: Boolean;
begin
  Result := ExpandConstant('{param:ISOLATED|0}') = '1';
end;
// A current-user rehearsal writes only to its explicit destination and creates
// a real uninstaller. It never registers an application or a shortcut.
function Rehearsal: Boolean;
begin
  Result := IsolatedInstall and (ExpandConstant('{param:REHEARSAL|0}') = '1');
end;
function KeepUninstaller: Boolean;
begin
  Result := (not IsolatedInstall) or Rehearsal;
end;
function InstallationMutex(Ignored: String): String;
begin
  if IsolatedInstall then Result := '' else Result := 'Local\MaloPreview.InstallGuard';
end;
// Win32 inspection is read-only and always selects the 64-bit view.
function MaloRegOpenKeyEx(Key: Integer; Subkey: String; Options, Access: Cardinal; var Handle: Integer): Integer;
  external 'RegOpenKeyExW@advapi32.dll stdcall';
function MaloRegQueryValueEx(Handle: Integer; Name: String; Reserved: Integer; var Kind: Cardinal; Data: Integer; var Size: Cardinal): Integer;
  external 'RegQueryValueExW@advapi32.dll stdcall';
function MaloRegCloseKey(Handle: Integer): Integer;
  external 'RegCloseKey@advapi32.dll stdcall';
function CheckMaloMachineValue(Path, Name, Expected: String; ExpectedKind: Cardinal): String;
var Handle, Status: Integer; Kind, Size: Cardinal; Actual: String;
begin
  Result := '';
  Status := MaloRegOpenKeyEx(-2147483646, Path, 0, $20119, Handle);
  if Status = 2 then exit;
  if Status <> 0 then begin Result := 'Cannot inspect machine registration: ' + Path; exit; end;
  try
    Size := 0;
    Status := MaloRegQueryValueEx(Handle, Name, 0, Kind, 0, Size);
    if Status = 2 then exit;
    if Status <> 0 then begin Result := 'Cannot inspect machine registration: ' + Path; exit; end;
    if (Kind <> ExpectedKind) or ((ExpectedKind = 0) and (Size <> 0)) then begin
      Result := 'Malo machine registration belongs to another installation or has conflicting data: ' + Path; exit;
    end;
    if ExpectedKind = 1 then begin
      if not RegQueryStringValue(HKLM64, Path, Name, Actual) or (CompareText(Actual, Expected) <> 0) then
        Result := 'Malo machine registration belongs to another installation or has conflicting data: ' + Path;
    end;
  finally
    MaloRegCloseKey(Handle);
  end;
end;

#include AssociationRegistry
[Run]
Filename: "{app}\Malo.exe"; Description: "{cm:LaunchProgram,Malo}"; Flags: nowait postinstall skipifsilent; Check: not IsolatedInstall
[CustomMessages]
chinesesimplified.RuntimeInfo=Malo 需要 Microsoft Edge WebView2。此电脑尚未安装，继续后将从微软下载并安装运行环境，需要联网。
chinesesimplified.RuntimeFailed=WebView2 未安装成功。请检查网络，或从微软官网安装 WebView2 Runtime 后重试。Malo 程序尚未替换。
english.RuntimeInfo=Malo needs Microsoft Edge WebView2. Setup will download and install this Microsoft runtime. An internet connection is required.
english.RuntimeFailed=WebView2 installation failed. Check your connection or install WebView2 Runtime from Microsoft and retry. Malo has not been replaced.
chinesesimplified.VersionUnknown=无法核对已有程序或安装包的版本，已停止安装。原程序和资料均保留。
english.VersionUnknown=Setup could not verify the installed or incoming version. No application files have been replaced.
chinesesimplified.Downgrade=此目录已有更高版本的 Malo，不支持降级。请使用相同或更高版本的安装包。
english.Downgrade=This directory contains a newer version of Malo. Downgrades are not supported. Use the same or a newer version of Setup.
[Code]
var
  IntegrationStepFailed: Boolean;
  PreviousAssets: TArrayOfString;
function GetFileAttributes(Path: String): Cardinal;
  external 'GetFileAttributesW@kernel32.dll stdcall';
function GetTickCount: Cardinal;
  external 'GetTickCount@kernel32.dll stdcall';
function PathHasLink(Path: String): Boolean;
var Parent: String;
begin
  Result := False;
  while Path <> '' do begin
    if (FileExists(Path) or DirExists(Path)) and ((GetFileAttributes(Path) and $400) <> 0) then begin Result := True; exit; end;
    Parent := ExtractFileDir(Path);
    if Parent = Path then exit;
    Path := Parent;
  end;
end;
function RuntimePresent: Boolean;
var V: String;
begin
  Result := (RegQueryStringValue(HKLM32, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', V) and (V <> '') and (V <> '0.0.0.0')) or
    (RegQueryStringValue(HKCU, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', V) and (V <> '') and (V <> '0.0.0.0'));
end;

function TargetExe: String;
begin
  if IsolatedInstall then Result := ExpandConstant('{app}\Malo-Trial.exe')
  else Result := ExpandConstant('{app}\Malo.exe');
end;

function PlainTree(Dir: String; Depth: Integer): Boolean;
var Entry: TFindRec;
begin
  Result := False;
  if (Depth > 40) or PathHasLink(Dir) then exit;
  if FindFirst(AddBackslash(Dir) + '*', Entry) then try
    repeat
      if (Entry.Name <> '.') and (Entry.Name <> '..') then begin
        if (Entry.Attributes and $400) <> 0 then exit;
        if (Entry.Attributes and $10) <> 0 then
          if not PlainTree(AddBackslash(Dir) + Entry.Name, Depth + 1) then exit;
      end;
    until not FindNext(Entry);
  finally
    FindClose(Entry);
  end;
  Result := True;
end;

function VerifiedLog(Dir: String): Boolean;
var Data: AnsiString; Entry: TFindRec;
begin
  Result := False;
  if not FileExists(Dir + '\unins000.exe') or
     not LoadStringFromFile(Dir + '\unins000.dat', Data) then exit;
  if (Pos('Inno Setup Uninstall Log (b) 64-bit', Data) <> 1) or
     (Pos('{E74411A5-5A7B-4966-AF32-8EF915881E60}', Data) = 0) then exit;
  if FindFirst(Dir + '\unins*.dat', Entry) then try
    repeat
      if CompareText(Entry.Name, 'unins000.dat') <> 0 then exit;
    until not FindNext(Entry);
  finally
    FindClose(Entry);
  end;
  Result := True;
end;

function VerifiedTarget: String;
var Dir, Expected: String; Owner: AnsiString; Entry: TFindRec;
begin
  Dir := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
  Result := 'Unsafe destination or foreign installation. No files replaced.';
  if (Length(Dir) < 4) or (Copy(Dir,2,2) <> ':\') or PathHasLink(Dir) or FileExists(Dir) then exit;
  if not DirExists(Dir) then begin Result := ''; exit; end;
  if IsolatedInstall and not Rehearsal then exit;
  if not FileExists(TargetExe) then begin
    // Reinstall may reuse the isolated data directory left by the uninstaller.
    if FindFirst(Dir + '\*', Entry) then try
      repeat
        if (Entry.Name <> '.') and (Entry.Name <> '..') then
          if not (Rehearsal and (CompareText(Entry.Name, 'UserData') = 0) and
                  ((Entry.Attributes and $10) <> 0) and ((Entry.Attributes and $400) = 0)) then exit;
      until not FindNext(Entry);
    finally
      FindClose(Entry);
    end;
    Result := '';
    exit;
  end;
  if not PlainTree(Dir, 0) or not VerifiedLog(Dir) then exit;
  Expected := 'machine';
  if Rehearsal then Expected := 'rehearsal';
  if not FileExists(Dir + '\malo-preview.assets') or
     not LoadStringFromFile(Dir + '\malo-preview.owner', Owner) or
     (CompareText(Owner, Expected + '|' + GetSHA256OfFile(TargetExe) + '|' + GetSHA256OfFile(Dir + '\malo-preview.assets')) <> 0) then exit;
  if not LoadStringsFromFile(Dir + '\malo-preview.assets', PreviousAssets) then exit;
  if FileExists(Dir + '\MoonReader.exe') or FileExists(Dir + '\update-source.json') then exit;
  if Rehearsal then begin
    if FileExists(Dir + '\Malo.exe') then exit;
  end else if FileExists(Dir + '\Malo-Trial.exe') or DirExists(Dir + '\UserData') then exit;
  Result := '';
end;

function CheckUpgradeVersion: String;
var Target: String; CurrentMS, CurrentLS, IncomingMS, IncomingLS: Cardinal;
begin
  Result := '';
  Target := TargetExe;
  if not FileExists(Target) then exit;
  if PathHasLink(Target) or not GetVersionNumbers(Target, CurrentMS, CurrentLS) or
    not GetVersionNumbers(ExpandConstant('{srcexe}'), IncomingMS, IncomingLS) then begin
    Result := CustomMessage('VersionUnknown'); exit;
  end;
  if (CurrentMS > IncomingMS) or ((CurrentMS = IncomingMS) and (CurrentLS > IncomingLS)) then
    Result := CustomMessage('Downgrade');
end;


function PrepareToInstall(var NeedsRestart: Boolean): String;
var Code: Integer;
begin
  SetArrayLength(PreviousAssets, 0);
  if IsolatedInstall then begin
    if IsAdminInstallMode or (ExpandConstant('{param:DIR|}') = '') or not WizardSilent then begin
      Result := 'Isolated installation requires /CURRENTUSER, /DIR and silent mode.'; exit;
    end;
  end else if not IsAdminInstallMode then begin
    Result := 'System installation requires administrator mode.'; exit;
  end;
  Result := VerifiedTarget;
  if Result <> '' then exit;
  Result := CheckUpgradeVersion;
  if Result <> '' then exit;
  if IsolatedInstall then begin
    if not RuntimePresent then Result := CustomMessage('RuntimeFailed');
    exit;
  end;
  Result := GeneratedMachineRegistrationConflict;
  if Result <> '' then exit;
  if not RuntimePresent then begin
    if not WizardSilent then
      if MsgBox(CustomMessage('RuntimeInfo'), mbConfirmation, MB_OKCANCEL) <> IDOK then begin
        Result := CustomMessage('RuntimeFailed'); exit;
      end;
    ExtractTemporaryFile('MicrosoftEdgeWebview2Setup.exe');
    if not Exec(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'), '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, Code) then begin
      Log('WebView2 bootstrapper could not start. System error: ' + IntToStr(Code));
      Result := CustomMessage('RuntimeFailed') + ' (' + IntToStr(Code) + ')';
    end else begin
      Log('WebView2 bootstrapper exit code: ' + IntToStr(Code));
      if not RuntimePresent then begin
        Result := CustomMessage('RuntimeFailed');
        if Code <> 0 then Result := Result + ' (' + IntToStr(Code) + ')';
      end;
    end;
  end;
  if Result <> '' then exit;
end;
procedure VerifyInstalledIntegration;
var Code: Integer; Directory, Report: String; Data: AnsiString;
begin
  IntegrationStepFailed := True;
  if CompareText(GetSHA256OfFile(ExpandConstant('{app}\Malo.exe')), '{#ExecutableSHA256}') <> 0 then
    RaiseException('Malo executable verification failed; integration was not repaired.');
  Directory := ExpandConstant('{commonappdata}\MaloPreview\InstallReports\') + GetDateTimeString('yyyymmdd-hhnnss', '-', '-') + '-' + IntToStr(GetTickCount);
  if PathHasLink(Directory) or DirExists(Directory) or not ForceDirectories(Directory) then
    RaiseException('Cannot create a unique integration install report.');
  Report := Directory + '\integration.json';
  // Generated machine registry rows defer all 22 writes to this one native
  // transaction. It supplies REG_NONE and verifies the machine scope.
  if not Exec(ExpandConstant('{app}\Malo.exe'), '--repair-machine-integration "' + Report + '"', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code) or
    (Code <> 0) or not LoadStringFromFile(Report, Data) or
    (Pos('"machineRegistered":true', Data) = 0) or (Pos('"error":null', Data) = 0) then begin
    Log('Integration install verification failed; report: ' + Report);
    RaiseException('Malo integration install verification failed. Report: ' + Report);
  end;
  Log('Verified machine integration. Report: ' + Report);
  IntegrationStepFailed := False;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var Code: Integer; ReportDirectory, Report: String;
begin
  if (CurUninstallStep <> usUninstall) or not IsAdminInstallMode then exit;
  if PathHasLink(ExpandConstant('{app}\Malo.exe')) or
     (CompareText(GetSHA256OfFile(ExpandConstant('{app}\Malo.exe')), '{#ExecutableSHA256}') <> 0) then
    RaiseException('Could not verify the installed program. No integration command was run.');
  ReportDirectory := ExpandConstant('{commonappdata}\MaloPreview\UninstallReports\') + GetDateTimeString('yyyymmdd-hhnnss', '-', '-') + '-' + IntToStr(GetTickCount);
  if PathHasLink(ReportDirectory) or DirExists(ReportDirectory) or not ForceDirectories(ReportDirectory) then
    RaiseException('Cannot create a unique machine integration uninstall report. Malo was preserved.');
  Report := ReportDirectory + '\machine-integration.json';
  if not Exec(ExpandConstant('{app}\Malo.exe'), '--unregister-machine-integration "' + Report + '"', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code) or
    (Code <> 0) or not FileExists(Report) then begin
    Log('Machine integration cleanup failed; report: ' + Report);
    RaiseException('Machine integration cleanup failed. The uninstall has stopped before deleting Malo. Report: ' + Report);
  end;
  Log('Machine integration cleanup completed; ownership conflicts are preserved. Report: ' + Report);
end;


function GetCustomSetupExitCode: Integer;
begin
  Result := 0;
  if IntegrationStepFailed then Result := 1;
end;

// Retire only unchanged, obsolete Vite chunks after a successful upgrade.
// Never enumerate personal documents or delete a directory.
function ChunkName(Row: String): String;
var I: Integer; Name: String;
begin
  Result := '';
  if (Length(Row) < 72) or (Length(Row) > 300) or (Row[65] <> ' ') then exit;
  Name := Copy(Row, 66, Length(Row));
  if (Pos('..', Name) <> 0) or (Pos('-', Name) = 0) or
     ((ExtractFileExt(Name) <> '.js') and (ExtractFileExt(Name) <> '.css')) then exit;
  for I := 1 to Length(Name) do
    if Pos(Name[I], 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-') = 0 then exit;
  Result := Name;
end;
procedure RetireChunks(Dir: String);
var Current: TArrayOfString; Names: TStringList; I: Integer; Name, Path: String;
begin
  if GetArrayLength(PreviousAssets) = 0 then exit;
  if not LoadStringsFromFile(Dir + '\malo-preview.assets', Current) then
    RaiseException('Cannot check the new asset list.');
  Names := TStringList.Create;
  try
    for I := 0 to GetArrayLength(Current) - 1 do begin
      Name := ChunkName(Current[I]);
      if Name = '' then RaiseException('Invalid asset list.');
      Names.Add(Lowercase(Name));
    end;
    if Names.Count = 0 then RaiseException('Empty asset list.');
    for I := 0 to GetArrayLength(PreviousAssets) - 1 do begin
      Name := ChunkName(PreviousAssets[I]);
      if (Name <> '') and (Names.IndexOf(Lowercase(Name)) < 0) then begin
        Path := Dir + '\app\assets\' + Name;
        if not PathHasLink(Path) and FileExists(Path) and
           (CompareText(GetSHA256OfFile(Path), Copy(PreviousAssets[I], 1, 64)) = 0) then begin
          if not DeleteFile(Path) then RaiseException('Close the old program and retry the upgrade.');
          Log('Removed superseded asset: ' + Name);
        end;
      end;
    end;
  finally
    Names.Free;
  end;
end;
procedure CurStepChanged(CurStep: TSetupStep);
var Mode, Dir: String;
begin
  if CurStep <> ssPostInstall then exit;
  IntegrationStepFailed := True;
  if CompareText(GetSHA256OfFile(TargetExe), '{#ExecutableSHA256}') <> 0 then
    RaiseException('Installed program verification failed.');
  if KeepUninstaller then begin
    Dir := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
    Mode := 'machine';
    if Rehearsal then Mode := 'rehearsal';
    if not SaveStringToFile(Dir + '\malo-preview.owner', Mode + '|{#ExecutableSHA256}|' + GetSHA256OfFile(Dir + '\malo-preview.assets'), False) then
      RaiseException('Could not write the installation record.');
  end;
  if not IsolatedInstall then VerifyInstalledIntegration;
  IntegrationStepFailed := True;
  if KeepUninstaller then RetireChunks(Dir);
  IntegrationStepFailed := False;
end;

[UninstallDelete]
Type: files; Name: "{app}\malo-preview.owner"
