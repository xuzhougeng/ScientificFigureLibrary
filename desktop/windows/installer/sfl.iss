; Per-user installer for the Windows local client. Built by
; `node scripts/package-local-client.mjs windows-x64 --installer`, which stages
; the bundled-Node package and passes its location and the version below.
; No administrator rights: defaults to %LOCALAPPDATA%\Programs.

#ifndef AppVersion
  #error Pass /DAppVersion=x.y.z
#endif
#ifndef FileVersion
  #error Pass /DFileVersion=x.y.z.0
#endif
#ifndef SourceDir
  #error Pass /DSourceDir=<staged bundled-Node package>
#endif
#ifndef OutputDir
  #define OutputDir "."
#endif

#define AppName "Scientific Figure Library"
#define AppUrl "https://github.com/xuzhougeng/ScientificFigureLibrary"

[Setup]
; Never change AppId: upgrades and uninstall find earlier installs by it.
AppId={{7D5AAE52-BF12-4BD2-9042-586BC36DE9F1}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppName}
AppPublisherURL={#AppUrl}
AppSupportURL={#AppUrl}/issues
AppUpdatesURL={#AppUrl}/releases
VersionInfoVersion={#FileVersion}
VersionInfoProductVersion={#AppVersion}
DefaultDirName={userpf}\ScientificFigureLibrary
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
; Setup and uninstall wait for a running SFL.exe (see desktop/windows/shell).
AppMutex=Local\ScientificFigureLibrary.Desktop
CloseApplications=yes
RestartApplications=no
DisableWelcomePage=yes
DisableDirPage=no
UsePreviousAppDir=yes
AllowNetworkDrive=no
AllowRootDirectory=no
DisableProgramGroupPage=yes
DisableReadyPage=yes
ShowLanguageDialog=auto
WizardStyle=modern
SetupIconFile=sfl.ico
UninstallDisplayIcon={app}\SFL.exe
UninstallDisplayName={#AppName}
OutputDir={#OutputDir}
OutputBaseFilename=ScientificFigureLibrary-{#AppVersion}-windows-x64-setup
Compression=lzma2/max
SolidCompression=yes

[Languages]
Name: "zh"; MessagesFile: "ChineseSimplified.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
en.SafeInstallDir=Choose an empty, dedicated local program folder or the registered SFL installation. Do not use a Library, an application data folder, or folders containing junctions or symbolic links.
zh.SafeInstallDir=请选择空的本机程序专用目录，或已登记的 SFL 安装目录。不能选择图库、应用数据目录，或含有目录联接、符号链接的路径。
en.MoveInstallDir=SFL is already installed at %1. Upgrade there, or uninstall it first to choose another folder.
zh.MoveInstallDir=SFL 已安装在 %1。请在原目录升级；如需更换位置，请先卸载，再重新安装。

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; Remove the previous version's top-level entries so stale files never mix
; with a new build. Generated from the staged package; see the build script.
#include "payload.iss"
Type: filesandordirs; Name: "{app}\.sfl-update"; Check: DedicatedUpgrade

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\SFL.exe"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\SFL.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\SFL.exe"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall unchecked skipifsilent
; The native shell alone requests a silent relaunch; never run both entries.
Filename: "{app}\SFL.exe"; Flags: nowait skipifnotsilent; Check: SelfUpdateRestart

[UninstallDelete]
; InitializeUninstall validates the registered directory and its tree first.
Type: filesandordirs; Name: "{app}\.sfl-update"
Type: dirifempty; Name: "{app}"

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{7D5AAE52-BF12-4BD2-9042-586BC36DE9F1}_is1';
  ReparsePoint = $400;
  DirectoryAttr = $10;
var
  UpgradeRootVerified: Boolean;

function Attributes(const Path: String): DWORD;
  external 'GetFileAttributesW@kernel32.dll stdcall';
function DriveType(const Root: String): UINT;
  external 'GetDriveTypeW@kernel32.dll stdcall';

function Within(const Path, Parent: String): Boolean;
begin
  Result := (Parent <> '') and (Pos(Uppercase(AddBackslash(Parent)), Uppercase(AddBackslash(Path))) = 1);
end;

function SafePath(const Dir: String): Boolean;
var
  Part, Parent, StateDir: String;
  Attr, Error: DWORD;
begin
  Result := False;
  if (Length(Dir) <= 3) or (Copy(Dir, 2, 2) <> ':\') or
     (DriveType(Copy(Dir, 1, 3)) <> 3) or (Pos(':', Copy(Dir, 3, Length(Dir))) > 0) or
     (Pos('~', Dir) > 0) or (CompareText(Dir, ExpandFileName(Dir)) <> 0) then exit;
  StateDir := ExpandConstant('{localappdata}\ScientificFigureLibrary');
  if Within(Dir, StateDir) or Within(StateDir, Dir) or
     Within(Dir, ExpandConstant('{userappdata}\ScientificFigureLibrary')) or
     Within(ExpandConstant('{userappdata}\ScientificFigureLibrary'), Dir) or
     Within(Dir, GetEnv('FIGURE_LIBRARY_DIR')) or
     Within(Dir, GetEnv('USERPROFILE') + '\.figure-library') or
     Within(Dir, ExpandConstant('{win}')) or Within(Dir, ExpandConstant('{commonpf64}')) or
     Within(Dir, ExpandConstant('{commonpf32}')) or
     (CompareText(Dir, ExpandConstant('{userpf}')) = 0) or
     (CompareText(Dir, ExpandConstant('{userdesktop}')) = 0) or
     (CompareText(Dir, ExpandConstant('{userdocs}')) = 0) then exit;
  Part := Dir;
  while Length(Part) > 3 do begin
    if (Part[Length(Part)] = '.') or (Part[Length(Part)] = ' ') then exit;
    Attr := Attributes(Part);
    if Attr = $FFFFFFFF then begin
      Error := DLLGetLastError;
      if (Error <> 2) and (Error <> 3) then exit; // Only missing paths are OK.
    end else begin
      if ((Attr and ReparsePoint) <> 0) or ((Attr and DirectoryAttr) = 0) then exit;
      if FileExists(AddBackslash(Part) + 'library.json') then exit;
    end;
    Parent := ExtractFileDir(Part);
    if Length(Parent) >= Length(Part) then exit;
    Part := Parent;
  end;
  Result := True;
end;

function RegisteredDir(var Dir: String): Boolean;
begin
  Result := RegQueryStringValue(HKCU64, UninstallKey, 'InstallLocation', Dir);
  if Result then Dir := RemoveBackslashUnlessRoot(Dir);
end;

function RegisteredUninstaller(const Dir: String): Boolean;
var
  Registered, Uninstaller: String;
begin
  Result := False;
  if not RegisteredDir(Registered) or (CompareText(Registered, Dir) <> 0) then exit;
  if not RegQueryStringValue(HKCU64, UninstallKey, 'UninstallString', Uninstaller) then exit;
  Uninstaller := RemoveQuotes(Uninstaller);
  Result := (CompareText(ExtractFileDir(Uninstaller), Dir) = 0) and
    (CompareText(Copy(ExtractFileName(Uninstaller), 1, 5), 'unins') = 0) and
    (CompareText(ExtractFileExt(Uninstaller), '.exe') = 0) and
    FileExists(Uninstaller) and FileExists(ChangeFileExt(Uninstaller, '.dat'));
end;

// Never descend through a junction, including a dangling link. On fresh
// installs require an empty folder; a manifest copied from a ZIP proves nothing.
function SafeTree(const Dir: String; Registered: Boolean): Boolean;
var
  F: TFindRec;
begin
  Result := False;
  if not FindFirst(AddBackslash(Dir) + '*', F) then begin
    Result := DLLGetLastError = 2; // Empty enumeration, not an access error.
    exit;
  end;
  try
    repeat
      if (F.Name <> '.') and (F.Name <> '..') then begin
        if not Registered or ((F.Attributes and ReparsePoint) <> 0) then exit;
        if ((F.Attributes and DirectoryAttr) <> 0) then
          if not SafeTree(AddBackslash(Dir) + F.Name, True) then exit;
      end;
    until not FindNext(F);
    Result := True;
  finally
    FindClose(F);
  end;
end;

function DirectoryError(const InputDir: String; var Upgrade: Boolean): String;
var
  Dir, Previous: String;
begin
  Dir := RemoveBackslashUnlessRoot(Trim(InputDir));
  Upgrade := False;
  Result := CustomMessage('SafeInstallDir');
  if not SafePath(Dir) then exit;
  if RegisteredDir(Previous) and DirExists(Previous) and (CompareText(Previous, Dir) <> 0) then begin
    Result := FmtMessage(CustomMessage('MoveInstallDir'), [Previous]);
    exit;
  end;
  if DirExists(Dir) then begin
    Upgrade := RegisteredUninstaller(Dir) and FileExists(AddBackslash(Dir) + 'SFL.exe') and
      FileExists(AddBackslash(Dir) + 'install-manifest.json');
    if not SafeTree(Dir, Upgrade) then exit;
  end;
  Result := '';
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Error: String;
  Upgrade: Boolean;
begin
  Result := True;
  if (CurPageID = wpSelectDir) and not WizardSilent then begin
    Error := DirectoryError(WizardDirValue, Upgrade);
    Result := Error = '';
    if not Result then MsgBox(Error, mbError, MB_OK);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := DirectoryError(ExpandConstant('{app}'), UpgradeRootVerified);
end;

function DedicatedUpgrade: Boolean;
begin
  Result := UpgradeRootVerified;
end;

function SelfUpdateRestart: Boolean;
var
  I: Integer;
begin
  Result := False;
  if not DedicatedUpgrade then exit;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/SFLRESTART') = 0 then Result := True;
end;

function InitializeUninstall: Boolean;
var
  Dir: String;
begin
  Dir := RemoveBackslashUnlessRoot(Trim(ExpandConstant('{app}')));
  Result := SafePath(Dir);
  if Result then Result := RegisteredUninstaller(Dir);
  if Result then Result := SafeTree(Dir, True);
  if not Result then
    SuppressibleMsgBox(CustomMessage('SafeInstallDir'), mbError, MB_OK, IDOK);
end;
