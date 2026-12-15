# One approved HTML control only. No clipboard, keystrokes, password fields or automatic submission.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
function Get-ApprovedControlResult {
  $r = [Console]::ReadLine() | ConvertFrom-Json
  if ($r.mode -notin @('prepare','fill') -or $r.kind -notin @('qr','phone','code')) {throw 'invalid'}
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class VisibleBrowser {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(long pt);
 public static bool Visible(IntPtr h,int x,int y){return GetForegroundWindow()==h && GetAncestor(WindowFromPoint(((long)y<<32)|(uint)x),2)==h;}
}
"@
  $hwnd=[IntPtr][long]$r.handle
  if([VisibleBrowser]::GetForegroundWindow() -ne $hwnd){throw 'inactive'}
  $w=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $app=Get-Process -Id $w.Current.ProcessId
  if($app.ProcessName -notin @('chrome','msedge','brave','firefox')){throw 'browser'}
  $found=$null
  foreach($node in $w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)){
    if(($node.GetRuntimeId() -join '.') -eq $r.elementId){
      if($found){throw 'ambiguous'}
      $found=$node
    }
  }
  if(!$found -or $found.Current.IsPassword -or $found.Current.IsOffscreen -or !$found.Current.IsEnabled){throw 'unavailable'}
  $walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
  $parent=$found
  $document=$null
  for($i=0;$i -lt 40 -and $parent;$i++){
    if($parent.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document){
      if($document){throw 'embedded'}
      $document=$parent
    }
    if($parent.Current.NativeWindowHandle -eq [long]$hwnd){break}
    $parent=$walker.GetParent($parent)
  }
  if(!$document){throw 'not webpage'}
  $val=[System.Windows.Automation.ValuePattern]::Pattern
  $page=[Uri]$document.GetCurrentPattern($val).Current.Value
  if(!$page.IsAbsoluteUri -or $page.Scheme -ne 'https' -or $page.UserInfo){throw 'origin'}
  $hostName='https://'+$page.IdnHost+$(if(!$page.IsDefaultPort){':'+$page.Port})
  $bounds=$found.Current.BoundingRectangle
  $name=$found.Current.Name
  $v=$found.Current.ControlType
  $fingerprint=@($app.Id,$app.StartTime.Ticks,$r.handle,($document.GetRuntimeId() -join '.'),$page.AbsoluteUri,$r.elementId,$name,$r.kind) -join '|'
  $sha=[Security.Cryptography.SHA256]::Create()
  try{$stamp=[Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($fingerprint)))}finally{$sha.Dispose()}
  $response=@{stamp=$stamp;target=$hostName+' · '+$app.ProcessName}
  if($r.kind -eq 'qr'){
    if($r.mode -ne 'prepare' -or $v -ne [System.Windows.Automation.ControlType]::Image -or $name -notmatch '扫码|二维码|QR|scan'){throw 'not qr'}
    $x=[int]$bounds.X;$y=[int]$bounds.Y;$width=[int]$bounds.Width;$height=[int]$bounds.Height
    if($width -lt 64 -or $width -gt 640 -or $height -lt 64 -or $height -gt 640 -or [Math]::Abs($width-$height) -gt $height*0.15){throw 'bounds'}
    for($j=0;$j -le 4;$j++){for($k=0;$k -le 4;$k++){
      if(![VisibleBrowser]::Visible($hwnd,($x+[int](($width-1)*$j/4)),($y+[int](($height-1)*$k/4)))){throw 'occluded'}
    }}
    $bmp=[Drawing.Bitmap]::new($width,$height)
    $graphics=[Drawing.Graphics]::FromImage($bmp)
    $memory=[IO.MemoryStream]::new()
    try{
      $graphics.CopyFromScreen($x,$y,0,0,$bmp.Size)
      if([VisibleBrowser]::GetForegroundWindow() -ne $hwnd -or !$found.Current.BoundingRectangle.Equals($bounds)){throw 'changed'}
      $bmp.Save($memory,[Drawing.Imaging.ImageFormat]::Png)
      if($memory.Length -gt 550000){throw 'large'}
      $response.image='data:image/png;base64,'+[Convert]::ToBase64String($memory.ToArray())
    }finally{$graphics.Dispose();$bmp.Dispose();$memory.Dispose()}
    return $response
  }
  if($v -ne [System.Windows.Automation.ControlType]::Edit){throw 'type'}
  $field=$found.GetCurrentPattern($val)
  if($field.Current.IsReadOnly -or $field.Current.Value){throw 'nonempty'}
  if($r.kind -eq 'phone'){
    if($name -notmatch '手机|电话|phone|mobile|tel'){throw 'field'}
  }elseif($name -notmatch '验证码|动态码|校验码|verification code|one.time code|one.time password|otp|sms code'){throw 'field'}
  if($r.mode -eq 'prepare'){return $response}
  if($r.stamp -cne $stamp -or [VisibleBrowser]::GetForegroundWindow() -ne $hwnd){throw 'changed'}
  if($r.kind -eq 'phone' -and $r.value -notmatch '^\+?[0-9]{6,16}$'){throw 'phone'}
  if($r.kind -eq 'code' -and $r.value -notmatch '^[0-9]{4,10}$'){throw 'code'}
  if([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge [long]$r.deadline){throw 'expired'}
  $field.SetValue([string]$r.value)
  return @{filled=$true}
}
try{$output=Get-ApprovedControlResult;[Console]::WriteLine(($output|ConvertTo-Json -Compress))}
catch{[Console]::WriteLine('{"unavailable":true}')}
