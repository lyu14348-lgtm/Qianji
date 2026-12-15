// Offline test entry point. No window, keyboard/mouse input or desktop lookup.
// The provider belongs to the in-memory button created in this process.
using System;
using System.Windows.Controls;
using System.Windows.Automation.Peers;
using System.Windows.Automation.Provider;
using System.Windows.Threading;

internal static class DeskTapFixture {
    [STAThread]
    public static int Main() {
        if(DeskTap.StartupStatus(true,false)!="ordinary" || DeskTap.StartupStatus(false,true)!="admin" ||
           DeskTap.StartupStatus(false,false)!="session") return 51;
        if(!DeskTap.PlainText("三体 hello") || DeskTap.PlainText("a\nb") || DeskTap.PlainText(new string('a',161)) || DeskTap.PlainText("  "))return 20;
        foreach(var label in new[]{"短信验证码","loginPassword","OTP","地址栏","creditCard","security code","终端","API token"})
            if(!DeskTap.ProtectedEdit(label))return 21;
        if(DeskTap.ProtectedEdit("标题"))return 22;
        if(!DeskTap.LiveText("") || !DeskTap.LiveText("你好\nabc") || DeskTap.LiveText("a\tb") ||
           DeskTap.LiveText("\u202e")||DeskTap.LiveText(new String('a',161)))return 34;
        var twice=DeskTap.Gesture("double",300,300,0,0,1920,1080);
        var right=DeskTap.Gesture("right",300,300,0,0,1920,1080);
        if(twice.Length!=5||twice[3].Flags!=2||twice[4].Flags!=4||
           right.Length!=3||right[1].Flags!=8||right[2].Flags!=16)return 32;
        var click=DeskTap.Gesture("click",960,540,0,0,1920,1080);
        var drag=DeskTap.Gesture("drag",350,350,980,550,1920,1080);
        var wheel=DeskTap.Gesture("wheel",200,360,-3,0,1920,1080);
        var move=DeskTap.Gesture("move",460,230,0,0,1920,1080);
        if(click.Length!=3||click[1].Flags!=2||click[2].Flags!=4||move.Length!=1||move[0].Flags!=0x8001)return 23;
        if(drag.Length!=19||drag[1].Flags!=2||drag[18].Flags!=4||drag[17].X<=drag[2].X)return 24;
        if(wheel.Length!=2||wheel[1].Flags!=0x800||(int)wheel[1].Data!=-360)return 25;
        if(DeskTap.Gesture("wheel",200,200,7,0,1920,1080)!=null||DeskTap.Gesture("drag",200,200,-10,100,1920,1080)!=null||
           DeskTap.Gesture("down",300,300,0,0,1920,1080)!=null)return 26;
        if(System.Runtime.InteropServices.Marshal.SizeOf(typeof(DeskTap.MouseBatchItem))!=40)return 27;
        int count = 0;
        var button = new Button { Content="Fixture" };
        button.Click += (sender,args) => { count++; };
        var peer = new ButtonAutomationPeer(button);
        var local = (IInvokeProvider)peer.GetPattern(PatternInterface.Invoke);
        var now=DateTime.UtcNow;
        var saved = new DeskTap.Target { Stamp="same", Key="fixture", X=123, Y=45, Expires=now.AddSeconds(2) };
        var current = new DeskTap.Target { Stamp="same", Key="fixture", X=123, Y=45, Activate=local.Invoke };
        foreach(string name in new[]{"ThreeBodyProblem","electron","consent","CredentialUIBroker","LogonUI","SystemSettings","cmd","powershell"})
            if(DeskTap.AllowedApplication(name)) return 2;
        foreach(string name in new[]{"chrome","msedge","firefox","notepad","calculatorapp","winword"})
            if(!DeskTap.AllowedApplication(name)) return 3;
        foreach(string label in new[]{"邮箱验证码","访问授权码","密码","OTP","One-time code","Authenticator","Security code"})
            if(!DeskTap.SensitiveField(label))return 12;
        if(DeskTap.SensitiveField("Document title"))return 13;
        const string ordinary=@"D:\Apps\校区 AI 客服.exe";
        if(!DeskTap.AllowedIdentity(ordinary,null,true,true,false,false,true) ||
            DeskTap.AllowedIdentity(ordinary,null,true,true,false,false) ||
            DeskTap.AllowedIdentity(ordinary,null,true,true,true,false,true) ||
            DeskTap.AllowedIdentity(ordinary,null,true,true,false,true,true) ||
            DeskTap.AllowedIdentity(ordinary,null,true,false,false,false,true) ||
            DeskTap.AllowedIdentity(ordinary,null,false,true,false,false,true) ||
            DeskTap.AllowedIdentity(ordinary,@"D:\Other\校区 AI 客服.exe",true,true,false,false,true))return 35;
        foreach(var file in new[]{"ThreeBodyProblem","powershell","cmd","CredentialUIBroker","WindowsTerminal","consent","TeamViewer","KeePass","mstsc","LogonUI"})
            if(DeskTap.AllowedIdentity(@"D:\Apps\"+file+".exe",null,true,true,false,false,true))return 36;
        if(!DeskTap.OrdinaryLevel("S-1-16-8192") || DeskTap.OrdinaryLevel("S-1-16-12288") ||
           DeskTap.OrdinaryLevel("S-1-16-16384") || DeskTap.OrdinaryLevel(""))return 37;
        const string root=@"C:\Fixture\Chrome.exe";
        if(!DeskTap.AllowedIdentity(root,null,true,true,false,false) ||
           !DeskTap.AllowedIdentity(@"C:\fixture\chrome.exe",root,true,true,false,false))return 9;
        if(DeskTap.AllowedIdentity(root,root,true,true,true,false) ||
           DeskTap.AllowedIdentity(root,root,true,true,false,true) ||
           DeskTap.AllowedIdentity(root,root,false,true,false,false) ||
           DeskTap.AllowedIdentity(root,root,true,false,false,false) ||
           DeskTap.AllowedIdentity(@"C:\Other\chrome.exe",root,true,true,false,false) ||
           DeskTap.AllowedIdentity(@"C:\Fixture\msedge.exe",root,true,true,false,false))return 10;
        if(!DeskTap.InForegroundTree(new IntPtr(16),16,5,5) ||
           DeskTap.InForegroundTree(new IntPtr(16),17,5,5) ||
           DeskTap.InForegroundTree(new IntPtr(16),16,6,5) ||
           DeskTap.InForegroundTree(IntPtr.Zero,0,5,5))return 11;
        if(DeskTap.InvokeVisible(saved,current,"other",now))return 4;
        current.Key="changed";
        if(DeskTap.InvokeVisible(saved,current,"same",now))return 5;
        current.Key=saved.Key;
        if(DeskTap.InvokeVisible(saved,current,"same",now.AddSeconds(3)))return 6;
        if(!DeskTap.InvokeVisible(saved,current,"same",now))return 7;
        Dispatcher.CurrentDispatcher.Invoke(DispatcherPriority.ApplicationIdle,new Action(delegate{}));
        if(count!=1)return 8;
        Console.WriteLine("WPF in-process button invocations: 1. Changed, expired and switched targets blocked.");
        return 0;
    }
}
