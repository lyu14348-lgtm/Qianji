// Single-session Windows helper. Bounded pointer gestures only. No raw keys,
// shell, clipboard, file operations, window titles or UI values. The separate
// read-only capture guard responds with a boolean only.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Windows.Automation;

internal static class DeskTap {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X,Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left,Top,Right,Bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window,out Rect bounds);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle,out uint process);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr handle,uint mode);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder value,int size,out int length);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int key);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd,StringBuilder result,int capacity);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr handle,uint flags,StringBuilder name,ref int size);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
    [DllImport("advapi32.dll",EntryPoint="GetTokenInformation")] static extern bool TokenValue(IntPtr token,int kind,out uint value,int length,out int used);
    [DllImport("advapi32.dll",EntryPoint="GetTokenInformation")] static extern bool TokenData(IntPtr token,int kind,IntPtr buffer,int length,out int used);
    static uint host;
    static bool ownerDesktop;
    static int width,height;
    static readonly int Session = Process.GetCurrentProcess().SessionId;
    static bool DefaultDesktop() {
        var desk=OpenInputDesktop(0,false,1);
        if(desk==IntPtr.Zero)return false;
        try {
            var name=new StringBuilder(64);
            int length;
            return GetUserObjectInformation(desk,2,name,128,out length) &&
                   String.Equals(name.ToString(),"Default",StringComparison.OrdinalIgnoreCase);
        } finally { CloseDesktop(desk); }
    }
    // Existing guest and paired-session support remains deliberately narrow.
    // The automatic owner session can additionally use normal application windows.
    internal static bool OrdinaryProgram(string path) {
        if(String.IsNullOrEmpty(path) || path.Length<7 || path[1]!=':' || path[2]!='\\' ||
           !Char.IsLetter(path[0]) || path.IndexOf(':',2)>=0 || path.IndexOf('/')>=0 ||
           path.IndexOf(@"\..\",StringComparison.Ordinal)>=0 || !path.EndsWith(".exe",StringComparison.OrdinalIgnoreCase))return false;
        string folder=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        if(String.IsNullOrEmpty(folder) || path.StartsWith(folder+@"\",StringComparison.OrdinalIgnoreCase))return false;
        string name=System.IO.Path.GetFileNameWithoutExtension(path);
        if(String.IsNullOrWhiteSpace(name))return false;
        // Never extend phone control to security UI, shells, command hosts,
        // credential managers or another remote session.
        return !System.Text.RegularExpressions.Regex.IsMatch(name,
            @"^(ThreeBody.*|electron|explorer|shell.*|consent|Credential.*|LogonUI|winlogon|lockapp|systemsettings.*|windowssecurity.*|securityhealth.*|taskmgr|mmc|regedit|cmd|powershell.*|pwsh|conhost|OpenConsole|WindowsTerminal.*|wt|wscript|cscript|mshta|rundll32|python.*|node|bash|wsl.*|mintty|putty|wezterm.*|alacritty|windowsterminal|terminal|code|code - insiders|devenv|cursor|mstsc|msrdc|quickassist|teamviewer.*|anydesk.*|gameviewer.*|rustdesk.*|todesk.*|keepass.*|1password.*|bitwarden.*|password.*)$",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase|System.Text.RegularExpressions.RegexOptions.CultureInvariant);
    }
    internal static bool AllowedIdentity(string path,string topPath,bool sameUser,bool sameSession,bool elevated,bool uiAccess,bool owner=false) {
        return sameUser && sameSession && !elevated && !uiAccess &&
            !String.IsNullOrEmpty(path) && path.EndsWith(".exe",StringComparison.OrdinalIgnoreCase) &&
            (AllowedApplication(System.IO.Path.GetFileNameWithoutExtension(path)) || (owner && OrdinaryProgram(path))) &&
            (topPath==null || String.Equals(path,topPath,StringComparison.OrdinalIgnoreCase));
    }
    // Query only. Never change a process token, request elevation or cross
    // Windows user/session boundaries. Browser renderers may have another pid
    // but must use the same executable as the verified foreground window.
    internal static bool OrdinaryLevel(string sid) {
        // Low-integrity browser renderers and normal (medium) interactive apps.
        return sid=="S-1-16-4096" || sid=="S-1-16-8192";
    }
    static bool OrdinaryToken(IntPtr token) {
        int length,used;
        TokenData(token,25,IntPtr.Zero,0,out length);
        if(length<IntPtr.Size || length>4096)return false;
        var info=Marshal.AllocHGlobal(length);
        try {
            return TokenData(token,25,info,length,out used) &&
                   OrdinaryLevel(new SecurityIdentifier(Marshal.ReadIntPtr(info)).Value);
        } finally { Marshal.FreeHGlobal(info); }
    }
    static string PermittedImage(int id,string topPath,bool desktopShell=false) {
        if(id<=0 || id==host)return null;
        var process=OpenProcess(0x1000,false,(uint)id); // PROCESS_QUERY_LIMITED_INFORMATION
        if(process==IntPtr.Zero)return null;
        IntPtr token=IntPtr.Zero,info=IntPtr.Zero;
        try {
            int length=1024,used;
            var image=new StringBuilder(length);
            uint elevated,uiAccess,session;
            if(!QueryFullProcessImageName(process,0,image,ref length) ||
               !OpenProcessToken(process,8,out token) || // TOKEN_QUERY
               !TokenValue(token,20,out elevated,4,out used) ||
               !TokenValue(token,26,out uiAccess,4,out used) ||
               !TokenValue(token,12,out session,4,out used) || !OrdinaryToken(token))return null;
            TokenData(token,1,IntPtr.Zero,0,out length); // TOKEN_USER
            if(length<IntPtr.Size || length>4096)return null;
            info=Marshal.AllocHGlobal(length);
            if(!TokenData(token,1,info,length,out used))return null;
            var owner=new SecurityIdentifier(Marshal.ReadIntPtr(info));
            using(var self=WindowsIdentity.GetCurrent()) {
                var path=image.ToString();
                if(desktopShell) {
                    var shell=System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe");
                    return owner.Equals(self.User) && session==Session && elevated==0 && uiAccess==0 &&
                        String.Equals(shell,path,StringComparison.OrdinalIgnoreCase) ? path : null;
                }
                return AllowedIdentity(path,topPath,owner.Equals(self.User),session==Session,elevated!=0,uiAccess!=0,ownerDesktop)?path:null;
            }
        } finally {
            if(info!=IntPtr.Zero) Marshal.FreeHGlobal(info);
            if(token!=IntPtr.Zero) CloseHandle(token);
            CloseHandle(process);
        }
    }
    internal static bool AllowedApplication(string name) {
            switch(name.ToLowerInvariant()) {
                case "msedge": case "chrome": case "firefox": case "brave": case "opera":
                case "vivaldi": case "notepad": case "calc": case "calculator":
                case "calculatorapp": case "mspaint": case "paintdotnet":
                case "winword": case "excel": case "powerpnt": case "wps":
                case "et": case "wpp": return true;
                default:return false;
            }
    }

    internal static bool SensitiveField(string label) {
        return !String.IsNullOrEmpty(label) && System.Text.RegularExpressions.Regex.IsMatch(label,
            @"验证码|校验码|动态码|安全码|授权码|口令|密码|密钥|密码箱|\b(otp|totp|pin|password|passcode|one[ -]?time|verification[ -]?code|security[ -]?code|authenticator|2fa|mfa)\b",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);
    }
    static bool GuardVisible(IntPtr bar) {
        uint id;
        Rect bounds;
        if(!IsWindowVisible(bar) || IsIconic(bar) || !GetWindowRect(bar,out bounds) ||
           GetWindowThreadProcessId(bar,out id)==0 || id!=host || bounds.Right<=bounds.Left || bounds.Bottom<=bounds.Top) return false;
        // Verify three points across the visible stop surface on the actual desktop.
        foreach(var part in new int[]{2,5,9}) {
            var point=new Point{X=bounds.Left+(bounds.Right-bounds.Left)*part/10,Y=bounds.Top+Math.Min(4,(bounds.Bottom-bounds.Top)/2)};
            if(GetAncestor(WindowFromPoint(point),2)!=bar) return false;
        }
        return true;
    }
    static bool SafeForCapture(IntPtr bar) {
        if(!DefaultDesktop() || !GuardVisible(bar))return false;
        var foreground=GetForegroundWindow();
        uint id;
        var kind=new StringBuilder(128);
        if(foreground==IntPtr.Zero || GetWindowThreadProcessId(foreground,out id)==0 ||
           GetClassName(foreground,kind,128)==0) return false;
        switch(kind.ToString()){
            case "#32770": case "Credential Dialog Xaml Host": case "CredentialUIBroker":
            case "ConsentUx": case "LockScreenBackstopFrame": case "WindowsSecurity":
            case "Winlogon": return false;
        }
        // Three-Body windows have native capture protection. Never read field
        // contents. Only consult UIA password metadata and focused field labels.
        if(id!=host) {
            var focused=AutomationElement.FocusedElement;
            if(focused!=null) {
                var state=focused.Current;
                if(state.IsPassword || (state.ControlType==ControlType.Edit &&
                   (SensitiveField(state.AutomationId) || SensitiveField(state.Name)))) return false;
            }
        }
        return GetForegroundWindow()==foreground && DefaultDesktop() && GuardVisible(bar);
    }
    static int Guard(IntPtr bar) {
        if(bar==IntPtr.Zero || SetThreadDpiAwarenessContext(new IntPtr(-4))==IntPtr.Zero) return 4;
        Console.WriteLine("guard");
        while(Console.ReadLine()=="check") {
            bool safe=false;
            try { safe=SafeForCapture(bar); } catch { }
            Console.WriteLine(safe?"safe":"blocked");
        }
        return 0;
    }
    static bool OrdinaryWindow(IntPtr window,uint process) {
        if(!IsWindowVisible(window) || IsIconic(window))return false;
        var root=AutomationElement.FromHandle(window);
        if(root==null)return false;
        var state=root.Current;
        object raw;
        if(!InForegroundTree(window,state.NativeWindowHandle,state.ProcessId,(int)process) ||
           !state.IsEnabled || state.IsOffscreen || state.IsPassword || state.ControlType!=ControlType.Window ||
           !root.TryGetCurrentPattern(WindowPattern.Pattern,out raw))return false;
        var info=((WindowPattern)raw).Current;
        return !info.IsModal && info.WindowInteractionState!=WindowInteractionState.BlockedByModalWindow &&
               info.WindowInteractionState!=WindowInteractionState.Closing;
    }
    static string Front() {
        var window=GetForegroundWindow();
        uint process;
        if(window==IntPtr.Zero || GetWindowThreadProcessId(window,out process)==0 || process==host ||
           GetAncestor(window,3)!=window || !DefaultDesktop()) return "none";
        var image=PermittedImage((int)process,null);
        if(image==null)return "none";
        var b=new StringBuilder(128);
        if(GetClassName(window,b,128)==0) return "none";
        switch(b.ToString()){
            case "#32770": case "Shell_TrayWnd": case "Progman": case "WorkerW":
            case "ConsoleWindowClass": case "CASCADIA_HOSTING_WINDOW_CLASS": return "none";
        }
        if(!AllowedApplication(System.IO.Path.GetFileNameWithoutExtension(image)) &&
           (!ownerDesktop || !OrdinaryWindow(window,process)))return "none";
        if(window!=GetForegroundWindow())return "none";
        return window.ToInt64()+":"+process;
    }

    internal sealed class Target {
        public string Key,Stamp;
        public int X,Y;
        public DateTime Expires;
        public Action Activate;
        public string Fill,Kind,Expected;
        public bool Focused;
        public int U,V;
    }
    internal static bool InvokeVisible(Target previous,Target current,string stamp,DateTime now) {
        if(previous==null || current==null || previous.Expires<=now || String.IsNullOrEmpty(previous.Key) || previous.Key!=current.Key ||
           current.Stamp!=stamp || previous.Stamp!=stamp || previous.X!=current.X || previous.Y!=current.Y)
           return false;
        current.Activate();
        return true;
    }
    internal static bool InForegroundTree(IntPtr root,int nativeHandle,int pid,int rootPid) {
        return root!=IntPtr.Zero && nativeHandle!=0 && pid==rootPid &&
          unchecked((uint)nativeHandle)==unchecked((uint)root.ToInt64());
    }
    internal static bool PlainText(string text) {
        return !String.IsNullOrWhiteSpace(text) && text.Length<=160 &&
            !System.Text.RegularExpressions.Regex.IsMatch(text,@"[\p{Cc}\p{Cf}\u2028\u2029]");
    }
    internal static bool ProtectedEdit(string label) {
        return SensitiveField(label) || (!String.IsNullOrEmpty(label) &&
            System.Text.RegularExpressions.Regex.IsMatch(label,@"地址栏|支付|银行卡|信用卡|私钥|助记词|令牌|密钥|密码|安全码|动态码|验证码|确认码|口令|终端|命令行|address bar|omnibox|pass(word|code)|secret|token|payment|credit.?card|cvc|cvv|recovery|verification|pin|otp|terminal|command|authenticator|one.?time",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant));
    }
    internal static bool LiveText(string text) {
        return text!=null && text.Length<=160 &&
            !System.Text.RegularExpressions.Regex.IsMatch(text.Replace("\n",""),@"[\p{Cc}\p{Cf}\u2028\u2029]");
    }
    static bool MatchesEdit(AutomationElement item, string expected, out ValuePattern value) {
        value=null;
        var state=item.Current;
        object raw;
        if(state.ControlType!=ControlType.Edit || state.IsPassword || !state.IsEnabled || state.IsOffscreen ||
           ProtectedEdit(state.Name) || ProtectedEdit(state.AutomationId) || ProtectedEdit(state.HelpText) ||
           !item.TryGetCurrentPattern(ValuePattern.Pattern,out raw)) return false;
        value=(ValuePattern)raw;
        return !value.Current.IsReadOnly && value.Current.Value.Replace("\r\n","\n")==expected;
    }
    // One bounded, all-at-once gesture. No remote button-down state survives
    // a network round trip, disconnection, application switch or cancellation.
    [StructLayout(LayoutKind.Sequential)] internal struct MouseBatchItem {
        public uint Type;
        private uint alignment; // x64 INPUT union starts at offset 8.
        public int X,Y;
        public uint Data,Flags,Time;
        public UIntPtr Extra;
    }
    [DllImport("user32.dll")] static extern uint SendInput(uint count,MouseBatchItem[] inputs,int size);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window,out Rect bounds);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr window,ref Point point);
    static bool Unmodified() {
        // Never combine a gesture with a physical button or a held shortcut.
        foreach(int vk in new int[]{1,2,4,16,17,18,91,92})if(GetAsyncKeyState(vk)<0)return false;
        return true;
    }
    static bool Inside(int x,int y,int w,int h) {
        return w>1 && h>1 && x>=w*.01 && x<=w*.99 && y>=h*.01 && y<=h*.99;
    }
    static MouseBatchItem MoveTo(int x,int y,int w,int h) {
        return new MouseBatchItem { Type=0, X=(int)Math.Round(65535.0*x/(w-1)), Y=(int)Math.Round(65535.0*y/(h-1)),Flags=0x8001 };
    }
    internal static MouseBatchItem[] Gesture(string kind,int x,int y,int u,int v,int w,int h) {
        if(!Inside(x,y,w,h))return null;
        var list=new System.Collections.Generic.List<MouseBatchItem>();
        list.Add(MoveTo(x,y,w,h));
        if(kind=="wheel" && u!=0 && u>=-6 && u<=6 && v==0)
            list.Add(new MouseBatchItem {Flags=0x800,Data=unchecked((uint)(120*u))});
        else if(kind=="drag" && Inside(u,v,w,h) && Math.Max(Math.Abs(u-x),Math.Abs(v-y))>=4){
            list.Add(new MouseBatchItem {Flags=2});
            for(int i=1;i<=16;i++)list.Add(MoveTo(x+(u-x)*i/16,y+(v-y)*i/16,w,h));
            list.Add(new MouseBatchItem {Flags=4});
        }else if((kind=="click"||kind=="double"||kind=="right") && u==0 && v==0) {
            for(int i=0;i<(kind=="double"?2:1);i++){
                list.Add(new MouseBatchItem {Flags=kind=="right"?8u:2u});
                list.Add(new MouseBatchItem {Flags=kind=="right"?16u:4u});
            }
        }else if(kind!="move"||u!=0||v!=0)return null;
        return list.ToArray();
    }
    static string PointerTarget(IntPtr top,uint pid,string path,int x,int y) {
        var pt=new Point{X=x,Y=y};
        Rect r;
        if(GetAncestor(WindowFromPoint(pt),2)!=top || !ScreenToClient(top,ref pt) ||
           !GetClientRect(top,out r)||pt.X<r.Left||pt.Y<r.Top||pt.X>=r.Right||pt.Y>=r.Bottom)return null;
        var el=AutomationElement.FromPoint(new System.Windows.Point(x,y));
        if(el==null)return null;
        var hit=el.Current;
        if(!hit.IsEnabled || hit.IsOffscreen || !hit.BoundingRectangle.Contains(x,y))return null;
        var node=el;
        var known=new System.Collections.Generic.List<int>{(int)pid};
        for(int i=0;i<36 && node!=null;i++,node=TreeWalker.ControlViewWalker.GetParent(node)){
            var a=node.Current;object win;
            if(a.IsPassword||a.ProcessId==host||a.ControlType==ControlType.TitleBar ||
               (a.ControlType==ControlType.Edit && (ProtectedEdit(a.Name)||ProtectedEdit(a.AutomationId)||ProtectedEdit(a.HelpText))) ||
               (node.TryGetCurrentPattern(WindowPattern.Pattern,out win) && ((WindowPattern)win).Current.IsModal))return null;
            if(!known.Contains(a.ProcessId)){
                if(PermittedImage(a.ProcessId,path)==null)return null;
                known.Add(a.ProcessId);
            }
            if(InForegroundTree(top,a.NativeWindowHandle,a.ProcessId,(int)pid)){
                var id=el.GetRuntimeId();
                return id==null||id.Length==0?null:String.Join(".",id)+"/"+hit.BoundingRectangle.ToString()+"/"+hit.ControlType.ProgrammaticName;
            }
        }
        return null;
    }
    static bool PathClear(IntPtr top,int x,int y,int u,int v){
        int steps=1+Math.Max(Math.Abs(u-x),Math.Abs(v-y))/6;
        for(int i=0;i<=steps;i++){
            var p=new Point{X=x+(u-x)*i/steps,Y=y+(v-y)*i/steps};
            if(GetAncestor(WindowFromPoint(p),2)!=top)return false;
        }
        return true;
    }
    static Target Pointer(string kind,string stamp,int x,int y,int u,int v) {
        var batch=Gesture(kind,x,y,u,v,width,height);
        if(batch==null||!Unmodified()||Front()!=stamp||stamp=="none")return null;
        var top=GetForegroundWindow();uint pid;
        if(GetWindowThreadProcessId(top,out pid)==0||top.ToInt64()+":"+pid!=stamp)return null;
        var path=PermittedImage((int)pid,null);
        if(path==null)return null;
        var start=PointerTarget(top,pid,path,x,y);
        if(start==null)return null;
        string end="";
        if(kind=="drag"){
            end=PointerTarget(top,pid,path,u,v);
            if(end==null||!PathClear(top,x,y,u,v))return null;
        }
        if(Front()!=stamp)return null;
        return new Target{Key=kind+"/"+start+"/"+end+"/"+u+"/"+v,Stamp=stamp,X=x,Y=y,
            Kind=kind,U=u,V=v,Expires=DateTime.UtcNow.AddSeconds(2),Activate=()=>{
                if(!Unmodified() || Front()!=stamp || !PathClear(top,x,y,kind=="drag"?u:x,kind=="drag"?v:y))
                    throw new InvalidOperationException();
                int size=Marshal.SizeOf(typeof(MouseBatchItem));
                uint n=SendInput((uint)batch.Length,batch,size);
                if(n!=batch.Length){
                    if(n>=2 && (kind=="click"||kind=="double"||kind=="right"||kind=="drag"))
                        SendInput(1,new[]{new MouseBatchItem {Flags=kind=="right"?16u:4u}},size);
                    throw new InvalidOperationException();
                }
            }};
    }
    static Target Locate(int x,int y,string stamp,string fill,bool focused=false,string expected="") {
        if(x < width*0.01 || x>width*0.99 || y<height*0.01 || y>height*0.99 ||
           stamp=="none" || Front()!=stamp) return null;
        var top=GetForegroundWindow();
        uint pid;
        if(GetWindowThreadProcessId(top,out pid)==0 || top.ToInt64()+":"+pid!=stamp)return null;
        var topImage=PermittedImage((int)pid,null);
        if(topImage==null)return null;
        var verified=new System.Collections.Generic.List<int>{(int)pid};
        if(GetAncestor(WindowFromPoint(new Point{X=x,Y=y}),2)!=top) return null;
        var item=AutomationElement.FromPoint(new System.Windows.Point(x,y));
        for(int i=0;i<4 && item!=null;i++,item=TreeWalker.ControlViewWalker.GetParent(item)) {
            var state=item.Current;
            if(state.IsPassword || !state.IsEnabled || state.IsOffscreen ||
               (!verified.Contains(state.ProcessId) && PermittedImage(state.ProcessId,topImage)==null) ||
               state.ProcessId==host || (fill==null && state.ControlType==ControlType.Edit)) return null;
            if(!verified.Contains(state.ProcessId))verified.Add(state.ProcessId);
            Action perform;
            var rect=state.BoundingRectangle;
            if(fill!=null) {
                if(state.ControlType!=ControlType.Edit) {
                    if(state.ControlType==ControlType.Button || state.ControlType==ControlType.Hyperlink)return null;
                    continue;
                }
                ValuePattern value;
                if((focused&&!state.HasKeyboardFocus)||!(focused?LiveText(fill):PlainText(fill))||!rect.Contains(x,y)||!MatchesEdit(item,expected,out value))return null;
                var field=item;
                perform=()=> {
                    ValuePattern current;
                    if((focused&&!field.Current.HasKeyboardFocus)||!MatchesEdit(field,expected,out current)) throw new InvalidOperationException();
                    current.SetValue(fill);
                    if(focused && (!field.Current.HasKeyboardFocus || current.Current.Value.Replace("\r\n","\n")!=fill))
                        throw new InvalidOperationException();
                };
            } else {
                if(state.ControlType!=ControlType.Button&&state.ControlType!=ControlType.Hyperlink) continue;
                object pattern;
                if(!rect.Contains(x,y) || !item.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)) return null;
                perform=((InvokePattern)pattern).Invoke;
            }
            var ancestor=item;
            bool anchored=false;
            for(int depth=0;ancestor!=null && depth<36;depth++) {
                var parent=ancestor.Current;
                object windowPattern;
                if(parent.IsPassword || parent.ProcessId==host ||
                   (!verified.Contains(parent.ProcessId) && PermittedImage(parent.ProcessId,topImage)==null) ||
                   (ancestor.TryGetCurrentPattern(WindowPattern.Pattern,out windowPattern) && ((WindowPattern)windowPattern).Current.IsModal) ||
                   (parent.ControlType==ControlType.Edit && (depth!=0 || fill==null)) ||
                   (fill!=null && (parent.ControlType==ControlType.ComboBox || ProtectedEdit(parent.AutomationId)))) return null;
                if(!verified.Contains(parent.ProcessId))verified.Add(parent.ProcessId);
                if(InForegroundTree(top,parent.NativeWindowHandle,parent.ProcessId,(int)pid)){anchored=true;break;}
                ancestor=TreeWalker.ControlViewWalker.GetParent(ancestor);
            }
            if(!anchored || GetAncestor(WindowFromPoint(new Point{X=x,Y=y}),2)!=top || Front()!=stamp)return null;
            var runtime=item.GetRuntimeId();
            if(runtime==null || runtime.Length==0)return null;
            return new Target {
                Stamp=stamp,X=x,Y=y,Activate=perform,Focused=focused,Fill=fill,Expected=expected,Expires=DateTime.UtcNow.AddSeconds(2),
                Key=state.ProcessId+"/"+String.Join(".",runtime)+"/"+rect.ToString()+"/"+state.ControlType.ProgrammaticName
            };
        }
        return null;
    }

    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    static bool OrdinaryShell() {
        uint pid;
        var hwnd=GetShellWindow();
        return hwnd!=IntPtr.Zero && GetWindowThreadProcessId(hwnd,out pid)!=0 &&
            PermittedImage((int)pid,null,true)!=null && hwnd==GetShellWindow();
    }
    // Local startup only. The same user's ordinary Explorer may reopen the
    // fixed installed application. No caller-supplied path, arguments or verb.
    // The guard and input protocols cannot invoke this path.
    [ComImport,Guid("85CB6900-4D95-11CF-960C-0080C7F4EE85"),InterfaceType(ComInterfaceType.InterfaceIsDual)]
    interface ShellWindows {
        void CountSlot(); void ItemSlot(); void EnumSlot(); void RegisterSlot();
        void PendingSlot(); void RevokeSlot(); void NavigateSlot(); void ActivateSlot();
        [return:MarshalAs(UnmanagedType.IDispatch)]
        object FindWindowSW(ref object location,ref object root,int kind,out int handle,int options);
    }
    static bool OpenNormally() {
        try {
            var dir=System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","ThreeBodyProblem");
            var binary=System.IO.Path.Combine(dir,"ThreeBodyProblem.exe");
            var expected=System.IO.Path.Combine(dir,@"resources\app\desktop\ThreeBodyDeskTap.exe");
            if(!String.Equals(Process.GetCurrentProcess().MainModule.FileName,expected,StringComparison.OrdinalIgnoreCase) ||
               !System.IO.File.Exists(binary) || !OrdinaryShell())return false;
            var windows=(ShellWindows)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39")));
            object desktop=0,root=null;int hwnd;
            var browser=windows.FindWindowSW(ref desktop,ref root,8,out hwnd,1);
            if(browser==null || hwnd==0 || !OrdinaryShell())return false;
            var prop=System.Reflection.BindingFlags.GetProperty;
            var doc=browser.GetType().InvokeMember("Document",prop,null,browser,null);
            var app=doc.GetType().InvokeMember("Application",prop,null,doc,null);
            if(!OrdinaryShell())return false;
            app.GetType().InvokeMember("ShellExecute",System.Reflection.BindingFlags.InvokeMethod,null,app,
                new object[]{binary,"--tb-standard-start",dir,"open",1});
            return true;
        } catch {return false;}
    }
    internal static string StartupStatus(bool ordinary,bool normalShell) {
        return ordinary?"ordinary":normalShell?"admin":"session";
    }
    [MTAThread]
    static int Main(string[] args) {
        if(args.Length<1 || !UInt32.TryParse(args[0],out host) || host==0 || !Console.IsInputRedirected) return 2;
        long bar;
        if(args.Length==3 && args[1]=="guard" && Int64.TryParse(args[2],out bar)) return Guard(new IntPtr(bar));
        if(args.Length==2 && (args[1]=="session" || args[1]=="normal-start")) {
            using(var self=WindowsIdentity.GetCurrent()) {
                bool ordinary=!new WindowsPrincipal(self).IsInRole(WindowsBuiltInRole.Administrator) && OrdinaryToken(self.Token);
                string status=StartupStatus(ordinary,!ordinary&&OrdinaryShell());
                if(status=="admin" && args[1]=="normal-start" && OpenNormally())status="reopened";
                Console.WriteLine(status);
            }
            return 0;
        }
        ownerDesktop=args.Length==2 && args[1]=="owner";
        if(args.Length!=1 && !ownerDesktop) return 2;
        using(var self=WindowsIdentity.GetCurrent()) {
            if(new WindowsPrincipal(self).IsInRole(WindowsBuiltInRole.Administrator) || !OrdinaryToken(self.Token)) {
                Console.WriteLine(OrdinaryShell()?"disabled elevated":"disabled session");
                return 3;
            }
        }
        if(SetThreadDpiAwarenessContext(new IntPtr(-4))==IntPtr.Zero || GetSystemMetrics(80)!=1) return 4;
        width=GetSystemMetrics(0);
        height=GetSystemMetrics(1);
        // Ownership lifetime is enforced by the host and server. An inactive
        // helper must not be reused across a disconnect or a long sleep.
        var expires=DateTime.UtcNow.AddSeconds(15);
        Console.WriteLine("ready "+width+" "+height);
        Target pending=null,clicked=null,field=null;
        string line;
        while((line=Console.ReadLine())!=null) {
            if(line.Length>768 || DateTime.UtcNow>=expires || GetSystemMetrics(80)!=1 ||
               GetSystemMetrics(0)!=width || GetSystemMetrics(1)!=height) return 5;
            expires=DateTime.UtcNow.AddSeconds(15);
            var previous=pending; pending=null;
            string result="blocked";
            try {
                var parts=line.Split(' ');
                int x,y,u=0,v=0;
                if(line=="probe") {
                    result=Front();
                    if(field!=null && result!=field.Stamp)field=null;
                } else if(line=="field" && clicked!=null){
                    var last=clicked; clicked=null;
                    // Inspect the clicked field locally. Never send an accessibility ID or value.
                    for(int i=0;i<6 && field==null;i++){
                        if(i>0)System.Threading.Thread.Sleep(i*10);
                        field=Locate(last.X,last.Y,last.Stamp,"a",true);
                    }
                    if(field!=null)result="editable";
                }
                else if(parts.Length>=4 && Int32.TryParse(parts[2],out x) && Int32.TryParse(parts[3],out y) &&
                        ((parts.Length==4 && (parts[0]=="move"||parts[0]=="click"||parts[0]=="double"||parts[0]=="right")) ||
                         (parts.Length==5 && parts[0]=="wheel" && Int32.TryParse(parts[4],out u)) ||
                         (parts.Length==6 && parts[0]=="drag" && Int32.TryParse(parts[4],out u) && Int32.TryParse(parts[5],out v)))){
                    clicked=null;field=null;
                    pending=Pointer(parts[0],parts[1],x,y,u,v);
                    if(pending!=null)result="ready";
                }
                else if(((parts.Length==4 && parts[0]=="prepare") || (parts.Length==5 && (parts[0]=="fill"||parts[0]=="focused"))) &&
                        Int32.TryParse(parts[2],out x) && Int32.TryParse(parts[3],out y)) {
                    string fill=parts.Length==5 ? (parts[4]=="-" && parts[0]=="focused" ? "" :
                        new UTF8Encoding(false,true).GetString(Convert.FromBase64String(parts[4]))) : null;
                    var focused=parts[0]=="focused";
                    pending=Locate(x,y,parts[1],fill,focused,focused && field!=null ? field.Expected : "");
                    if(focused && (field==null || pending==null || pending.Key!=field.Key ||
                       pending.Stamp!=field.Stamp || x!=field.X || y!=field.Y))pending=null;
                    field=null;clicked=null;
                    if(pending!=null) result="ready";
                } else if(line=="invoke" && previous!=null && previous.Expires>DateTime.UtcNow) {
                    var deadline=DateTime.UtcNow.AddMilliseconds(500);
                    if(deadline<previous.Expires)previous.Expires=deadline;
                    var current=previous.Kind==null ? Locate(previous.X,previous.Y,previous.Stamp,previous.Fill,previous.Focused,previous.Expected) :
                        Pointer(previous.Kind,previous.Stamp,previous.X,previous.Y,previous.U,previous.V);
                    var front=Front();
                    try {
                        if(InvokeVisible(previous,current,front,DateTime.UtcNow)){
                            if(previous.Kind=="click") clicked=current;
                            // Bind the next revision to the same focused element and the last
                            // value this session wrote. Never overwrite an independent edit.
                            if(previous.Focused)field=new Target{X=current.X,Y=current.Y,Stamp=current.Stamp,
                                Key=current.Key,Expected=previous.Fill};
                            result="done";
                        }
                    } catch { result="uncertain"; }
                }
            } catch { result="blocked"; }
            Console.WriteLine(result);
        }
        return 0;
    }
}
