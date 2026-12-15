#ifndef AppVersion
  #error AppVersion is required
#endif
#ifndef ProjectRoot
  #error ProjectRoot is required
#endif
[Setup]
AppId={{B57086E6-C85C-40A7-91CB-B5519ADFE74F}
AppName=千机社区版 · Qianji Community
AppVersion={#AppVersion}
AppPublisher=Qianji Contributors
DefaultDirName={localappdata}\Programs\QianjiCommunity
DefaultGroupName={cm:QianjiName}
UsePreviousGroup=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#ProjectRoot}\..\
OutputBaseFilename=Qianji-Community-Setup-{#AppVersion}
SetupIconFile={#ProjectRoot}\desktop\app-icon.ico
UninstallDisplayIcon={app}\ThreeBodyProblem.exe
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
VersionInfoVersion={#AppVersion}.0
[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
[CustomMessages]
english.QianjiName=Qianji Community
chinesesimplified.QianjiName=千机社区版
english.LaunchQianji=Launch Qianji
chinesesimplified.LaunchQianji=启动千机
[Files]
Source: "{#ProjectRoot}\releases\{#AppVersion}\ThreeBodyProblem-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{group}\{cm:QianjiName}"; Filename: "{app}\ThreeBodyProblem.exe"; Parameters: "--open-qianji"; AppUserModelID: "Qianji.Community"; AppUserModelToastActivatorCLSID: "73F5A872-0663-4ADF-A1E1-80C1E18906BB"
Name: "{userdesktop}\{cm:QianjiName}"; Filename: "{app}\ThreeBodyProblem.exe"; Parameters: "--open-qianji"; AppUserModelID: "Qianji.Community"; AppUserModelToastActivatorCLSID: "73F5A872-0663-4ADF-A1E1-80C1E18906BB"
[Run]
Filename: "{app}\ThreeBodyProblem.exe"; Description: "{cm:LaunchQianji}"; Flags: nowait postinstall skipifsilent runasoriginaluser
