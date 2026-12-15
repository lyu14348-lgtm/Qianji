# Local stdio MCP server. Launched only by the approved Windows command host.
# No password values, raw input injection, elevation, or account changes.
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class ThreeBodyAppWindow {
 delegate bool Enumerate(IntPtr hwnd, IntPtr state);
 [DllImport("user32.dll")]static extern bool EnumWindows(Enumerate callback,IntPtr state);
 [DllImport("user32.dll")]static extern bool EnumChildWindows(IntPtr root,Enumerate callback,IntPtr state);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr handle,out uint pid);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr handle);
 [DllImport("user32.dll")]static extern bool IsIconic(IntPtr handle);
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
 static bool Owned(IntPtr handle,uint expected){
  uint pid;GetWindowThreadProcessId(handle,out pid);return pid==expected&&IsWindowVisible(handle);
 }
 // Packaged Calculator can have an ApplicationFrameHost frame and an app-owned child.
 public static long[] Find(uint expected){
  var windows=new System.Collections.Generic.List<long>();
  EnumWindows((h,p)=>{
   if(!IsWindowVisible(h)||IsIconic(h))return true;
   bool found=Owned(h,expected);
   if(!found)EnumChildWindows(h,(child,s)=>{found=Owned(child,expected);return !found;},IntPtr.Zero);
   if(found)windows.Add(h.ToInt64());
   return true;
  },IntPtr.Zero);
  return windows.ToArray();
 }
}
public static class ThreeBodyLegacyControl {
 [DllImport("user32.dll",SetLastError=true)]public static extern int GetWindowLong(IntPtr h,int index);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr SendMessageTimeout(IntPtr h,uint m,IntPtr w,string text,uint flags,uint timeout,out IntPtr result);
 [DllImport("user32.dll",EntryPoint="SendMessageTimeoutW",SetLastError=true)]static extern IntPtr SendMessageTimeoutRaw(IntPtr h,uint m,IntPtr w,IntPtr l,uint flags,uint timeout,out IntPtr result);
 public static bool Password(IntPtr h){return (GetWindowLong(h,-16)&0x20)!=0;}
 public static void Apply(IntPtr h,int expectedPid,string text,bool edit){uint pid;GetWindowThreadProcessId(h,out pid);if(pid!=expectedPid)throw new InvalidOperationException("TARGET_CHANGED");IntPtr result;
  if(edit){if(Password(h)||(GetWindowLong(h,-16)&0x800)!=0)throw new InvalidOperationException("HUMAN_INPUT_REQUIRED");if(SendMessageTimeout(h,12,IntPtr.Zero,text,2,2000,out result)==IntPtr.Zero)throw new InvalidOperationException("OUTCOME_UNKNOWN");}
  else if(SendMessageTimeoutRaw(h,0xF5,IntPtr.Zero,IntPtr.Zero,2,2000,out result)==IntPtr.Zero)throw new InvalidOperationException("OUTCOME_UNKNOWN");
 }
}
'@
function Test-ExternalWindow($candidate){
 if(!$candidate){return $false}
 $ownerId=$candidate.Current.ProcessId
 if($ownerId -le 0 -or $ownerId -eq $PID){return $false}
 try {
  $owner=Get-Process -Id $ownerId -ErrorAction Stop
  return $owner.ProcessName -notin @('ThreeBodyProblem','electron')
 } catch {return $false}
}
function Window([string]$handle){
 if($handle -notmatch '^\d+$'){throw 'WINDOW_HANDLE_REQUIRED'}
 $w=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$handle)
 if(!(Test-ExternalWindow $w)){throw 'WINDOW_UNAVAILABLE'}
 return $w
}
function Elements($window){return $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)}
function Key($e){return ($e.GetRuntimeId() -join '.')}
function Get-InputPurpose([string]$label){
 if($label -match '验证码|动态码|校验码|一次性密码|verification[ -]?code|one.time (code|password)|\botp\b|sms[ -]?code'){return 'Verification code'}
 if($label -match '手机|电话|phone|mobile|\btel\b'){return 'Phone number'}
 if($label -match '密码|口令|password|passcode|\bpin\b'){return 'Password'}
 return ''
}
function Get-MaskedLabel([string]$label,[bool]$editable=$false){
 # Some UIA providers include typed text in Name, even on ordinary fields.
 # Never read ValuePattern here. For login fields only return their purpose.
 if($editable -or $label -match '\d{4}'){
  $purpose=Get-InputPurpose $label
  if($purpose){return $purpose}
 }
 $label=$label -replace '(?i)([?&](?:code|access_token|id_token|token|otp|phone|mobile)=)[^&#\s]+','$1[hidden]'
 $label=$label -replace '(?<![a-zA-Z0-9.-])\+?\d(?:[ ()-]?\d){3,15}(?![a-zA-Z0-9.-])','[hidden]'
 if($label.Length -gt 256){return $label.Substring(0,256)+'...'}
 return $label
}
function Inspect($w){
 $items=@();$count=0
 foreach($e in (Elements $w)){
  if($count++ -ge 200){break}
  try{
   $state=$e.Current
   $legacyEdit=$state.ClassName -match '(?i)(\.EDIT\.|^Edit$)'
   if($state.IsPassword -or ($legacyEdit -and [ThreeBodyLegacyControl]::Password([IntPtr]$state.NativeWindowHandle))){continue}
   $editable=$legacyEdit -or $state.ControlType -eq [System.Windows.Automation.ControlType]::Edit
   $items+=@{id=(Key $e);name=(Get-MaskedLabel $state.Name $editable);type=$state.ControlType.ProgrammaticName;className=$state.ClassName;enabled=$state.IsEnabled;offscreen=$state.IsOffscreen}
  }catch{}
 }
 return @{window=(Get-MaskedLabel $w.Current.Name);handle=([long]$w.Current.NativeWindowHandle).ToString();elements=$items;limit=200}
}
function Get-VerifiedAppWindows([string]$app){
 $system=[Environment]::SystemDirectory
 $packages=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WindowsApps'
 if($app -ceq 'calculator'){
  $processNames=@('calc','win32calc','Calculator','CalculatorApp')
  $fixed=@((Join-Path $system 'calc.exe'),(Join-Path $system 'win32calc.exe'))
  $package='Microsoft.WindowsCalculator_*__8wekyb3d8bbwe\Calculator*.exe'
 }else{
  $processNames=@('notepad')
  $fixed=@((Join-Path $system 'notepad.exe'),(Join-Path ([Environment]::GetFolderPath('Windows')) 'notepad.exe'))
  $package='Microsoft.WindowsNotepad_*__8wekyb3d8bbwe\Notepad\Notepad.exe'
 }
 foreach($process in (Get-Process -Name $processNames -ErrorAction SilentlyContinue)){
  try{
   $path=$process.Path
   if(!$path -or ($path -notin $fixed -and $path -notlike (Join-Path $packages $package))){continue}
   foreach($id in [ThreeBodyAppWindow]::Find($process.Id)){
    [pscustomobject]@{id=$id;key=([string]$process.Id+':'+[string]$id)}
   }
  }catch{}
 }
}
function Open-ApprovedApp($a){
 if($a -isnot [PSCustomObject] -or @($a.PSObject.Properties).Count -ne 1 -or
    ![string]::Equals($a.PSObject.Properties.Name,'app',[StringComparison]::Ordinal) -or $a.app -isnot [string] -or
    (![string]::Equals($a.app,'calculator',[StringComparison]::Ordinal) -and
     ![string]::Equals($a.app,'notepad',[StringComparison]::Ordinal))){throw 'INVALID_APP'}
 $system=[Environment]::SystemDirectory
 $exe=if($a.app -ceq 'calculator'){Join-Path $system 'calc.exe'}else{Join-Path $system 'notepad.exe'}
 if(![IO.File]::Exists($exe)){throw 'APP_NOT_INSTALLED'}
 $before=@(Get-VerifiedAppWindows $a.app)
 $foreground=[ThreeBodyAppWindow]::GetForegroundWindow().ToInt64()
 # Windows Explorer owns the user-visible application after the short-lived
 # MCP command ends. Only the fixed system executable is passed, with no args.
 $shell=(New-Object -ComObject Shell.Application).Windows()
 $desktopHandle=0
 $desktop=$shell.FindWindowSW(0,$null,8,[ref]$desktopHandle,1)
 $null=$desktop.Document.Application.ShellExecute($exe,'',$system,'open',1)
 $until=[DateTime]::UtcNow.AddSeconds(12)
 do{
  Start-Sleep -Milliseconds 250
  $active=[ThreeBodyAppWindow]::GetForegroundWindow().ToInt64()
  foreach($item in @(Get-VerifiedAppWindows $a.app)){
   if($item.key -notin $before.key -or ($item.id -eq $active -and $active -ne $foreground)){
    return @{requested=$true;app=$a.app;verified=$true;method='window';handle=[string]$item.id}
   }
  }
 }while([DateTime]::UtcNow -lt $until)
 return @{requested=$true;app=$a.app;verified=$false;method='unconfirmed';handle=$null}
}
# Verify only the foreground browser toolbar. Never inspect documents or
# include an observed address (which may belong to another tab) in a receipt.
function Test-BrowserAddress([uri]$expected){
 try {
  $h=[ThreeBodyAppWindow]::GetForegroundWindow()
  if($h -eq [IntPtr]::Zero){return $false}
  $browser=[System.Windows.Automation.AutomationElement]::FromHandle($h)
  if((Get-Process -Id $browser.Current.ProcessId).ProcessName -notin @('msedge','chrome','brave')){return $false}
  $toolbar=[System.Windows.Automation.ControlType]::ToolBar
  $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,$toolbar)
  $tree=[System.Windows.Automation.TreeScope]::Descendants
  $bar=$browser.FindFirst($tree,$condition)
  if(!$bar){return $false}
  $edit=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)
  $box=$bar.FindFirst($tree,$edit)
  if(!$box -or $box.Current.IsOffscreen -or $box.Current.IsPassword -or $box.Current.HasKeyboardFocus -or $box.Current.ProcessId -ne $browser.Current.ProcessId -or $box.Current.Name -notmatch '^(Address and search bar|Search or enter web address|地址和搜索栏|地址和搜索条|地址栏和搜索栏)$'){return $false}
  $value=$box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
  if([ThreeBodyAppWindow]::GetForegroundWindow() -ne $h){return $false}
  return ($value -ceq $expected.AbsoluteUri -or $value -ceq $expected.AbsoluteUri.TrimEnd('/') -and $expected.PathAndQuery -ceq '/' -or ($expected.IsLoopback -and $expected.Scheme -eq 'http' -and $value -ceq $expected.AbsoluteUri.Substring(7)))
 }catch{return $false}
}
function Tool([string]$name,$a){
 if($name -ceq 'launch_app'){return Open-ApprovedApp $a}
 if($name -eq 'list_windows'){
  $items=@();foreach($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)){
   try{if((Test-ExternalWindow $w) -and $w.Current.Name){$items+=@{handle=([long]$w.Current.NativeWindowHandle).ToString();name=(Get-MaskedLabel $w.Current.Name);pid=$w.Current.ProcessId}}}catch{}
  };return @{windows=$items}
 }
 if($name -eq 'open_url'){
  $uri=[Uri]$a.url;if(!$uri.IsAbsoluteUri -or $uri.Scheme -notin @('http','https') -or $uri.UserInfo){throw 'INVALID_URL'}
  # The command host tears down its job tree as soon as the MCP response is
  # read. Delegate the exact approved URI to the Windows shell synchronously.
  if(!$uri.Host -or $a.url -match '[\x00-\x20"\\]'){throw 'INVALID_URL'}
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null=[Windows.System.Launcher,Windows.System,ContentType=WindowsRuntime]
  $operation=[Windows.System.Launcher]::LaunchUriAsync($uri)
  $asTask=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1
  $task=$asTask.MakeGenericMethod([bool]).Invoke($null,@($operation))
  if(!$task.Wait(12000) -or !$task.Result){throw 'BROWSER_LAUNCH_NOT_ACCEPTED'}
  # Windows may acknowledge activation before the handler has handed the URI off.
  Start-Sleep -Milliseconds 2500
  return @{requested=$true;url=$uri.AbsoluteUri;verified=(Test-BrowserAddress $uri);method='addressBar';next='This receipt does not confirm page contents. Never repeat a launch for verification.'}
 }
 $w=Window ([string]$a.handle)
 if($name -eq 'inspect_window'){return (Inspect $w)}
 $matches=@();foreach($e in (Elements $w)){try{if((Key $e) -eq [string]$a.elementId){$matches+=,$e}}catch{}}
 if($matches.Count -ne 1){throw 'TARGET_CHANGED_INSPECT_AGAIN'}
 $target=$matches[0];if($target.Current.IsPassword){throw 'HUMAN_PASSWORD_ENTRY_REQUIRED'}
 if(!$target.Current.IsEnabled -or $target.Current.IsOffscreen){throw 'TARGET_NOT_INTERACTIVE'}
 if($name -eq 'set_value'){
  if(Get-InputPurpose $target.Current.Name){throw 'HUMAN_INPUT_REQUIRED'}
  if(([string]$a.value).Length -gt 4000){throw 'VALUE_TOO_LONG'}
  $pattern=$null
  if($target.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)){
   if($pattern.Current.IsReadOnly){throw 'TARGET_READ_ONLY'};$pattern.SetValue([string]$a.value)
  }elseif($target.Current.ClassName -match '(?i)(\.EDIT\.|^Edit$)'){
   [ThreeBodyLegacyControl]::Apply([IntPtr]$target.Current.NativeWindowHandle,$w.Current.ProcessId,[string]$a.value,$true)
  }else{throw 'TARGET_NOT_EDITABLE'}
 }elseif($name -eq 'invoke_element'){
  $pattern=$null
  if($target.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){$pattern.Invoke()}
  elseif($target.Current.ClassName -match '(?i)(\.BUTTON\.|^Button$)'){[ThreeBodyLegacyControl]::Apply([IntPtr]$target.Current.NativeWindowHandle,$w.Current.ProcessId,'',$false)}
  else{throw 'TARGET_NOT_INVOKABLE'}
 }else{throw 'TOOL_NOT_SUPPORTED'}
 Start-Sleep -Milliseconds 150
 return @{performed=$true;observation=(Inspect $w)}
}
$tools=@(
 @{name='launch_app';description='Launch Calculator or Notepad only and verify a visible window.';inputSchema=@{type='object';properties=@{app=@{type='string';enum=@('calculator','notepad')}};required=@('app');additionalProperties=$false}},
 @{name='list_windows';description='List visible local Windows applications. No computer actions are performed.';inputSchema=@{type='object';properties=@{}}},
 @{name='inspect_window';description='Read the accessible controls of one exact window. Password controls are excluded.';inputSchema=@{type='object';properties=@{handle=@{type='string'}};required=@('handle')}},
 @{name='invoke_element';description='Invoke one exact UIA control from a fresh inspection. Requires owner approval of the exact action. Do not use for login secrets.';inputSchema=@{type='object';properties=@{handle=@{type='string'};elementId=@{type='string'}};required=@('handle','elementId')}},
 @{name='set_value';description='Set an ordinary editable control; password fields are always refused. Inspect before choosing the element.';inputSchema=@{type='object';properties=@{handle=@{type='string'};elementId=@{type='string'};value=@{type='string'}};required=@('handle','elementId','value')}},
 @{name='open_url';description='Request navigation and check the foreground browser address only. Humans complete login and verification.';inputSchema=@{type='object';properties=@{url=@{type='string'}};required=@('url')}}
)
while($null -ne ($line=[Console]::ReadLine())){
 try{
  $r=$line|ConvertFrom-Json
  if($null -eq $r.id){continue}
  if($r.method -eq 'initialize'){$result=@{protocolVersion='2025-03-26';capabilities=@{tools=@{}};serverInfo=@{name='Qianji Windows Desktop';version='0.20.0'}}}
  elseif($r.method -eq 'tools/list'){$result=@{tools=$tools}}
  elseif($r.method -eq 'tools/call'){
   try{$value=Tool ([string]$r.params.name) $r.params.arguments;$result=@{content=@(@{type='text';text=($value|ConvertTo-Json -Compress -Depth 20)});isError=$false}}
   catch{$result=@{content=@(@{type='text';text='The requested desktop action did not complete. Re-inspect or ask the human for assistance.'});isError=$true}}
  }else{throw 'UNSUPPORTED_METHOD'}
  [Console]::WriteLine((@{jsonrpc='2.0';id=$r.id;result=$result}|ConvertTo-Json -Compress -Depth 30))
 }catch{if($r -and $null -ne $r.id){[Console]::WriteLine((@{jsonrpc='2.0';id=$r.id;error=@{code=-32603;message='Local desktop MCP request failed'}}|ConvertTo-Json -Compress -Depth 5))}}
}
