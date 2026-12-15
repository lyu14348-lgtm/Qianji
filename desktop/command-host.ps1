param([string]$Spec)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$ErrorActionPreference='Stop'
$taskSpec=Get-Content -LiteralPath $Spec -Raw -Encoding UTF8 | ConvertFrom-Json
Add-Type -AssemblyName System.Web.Extensions
Add-Type -ReferencedAssemblies System.Web.Extensions,System -TypeDefinition @'
using System;
using System.Text;
using System.IO;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
public class ThreeBodyCommandHost {
 [StructLayout(LayoutKind.Sequential)] struct SA {public int nLength;public IntPtr descriptor;[MarshalAs(UnmanagedType.Bool)]public bool inherit;}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct SI {public int cb;public string reserved,desktop,title;public uint x,y,xsize,ysize,xc,yc,fill,flags;public ushort show,reserved2;public IntPtr reservedPtr,input,output,error;}
 [StructLayout(LayoutKind.Sequential)] struct PI {public IntPtr process,thread;public uint pid,tid;}
 [StructLayout(LayoutKind.Sequential)] struct Basic {public long processTime,jobTime;public uint flags;public UIntPtr minimum,maximum;public uint active;public UIntPtr affinity;public uint priority,scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct IO {public ulong a,b,c,d,e,f;}
 [StructLayout(LayoutKind.Sequential)] struct Limits {public Basic basic;public IO io;public UIntPtr processMemory,jobMemory,peakProcess,peakJob;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr CreateJobObject(IntPtr a,string name);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool SetInformationJobObject(IntPtr job,int type,ref Limits info,uint length);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref SA attr,int size);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr CreateFile(string name,uint access,uint share,ref SA attr,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateProcess(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref SI startup,out PI process);
 [DllImport("kernel32.dll")]static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
 [DllImport("kernel32.dll")]static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll")]static extern bool ReadFile(IntPtr file,byte[] buffer,int size,out int read,IntPtr overlapped);
 [DllImport("kernel32.dll")]static extern bool WriteFile(IntPtr file,byte[] buffer,int size,out int written,IntPtr overlapped);
 [DllImport("kernel32.dll")]static extern bool TerminateProcess(IntPtr process,uint code);
 public class Result {public int exitCode;public string stdout,stderr;public bool timedOut,outputLimit;}
 static string Quote(string s) {if(s.IndexOf('"')<0 && s.IndexOf(' ')<0 && s.IndexOf('\t')<0 && s.Length>0)return s;var b=new StringBuilder("\"");int slashes=0;foreach(char c in s){if(c=='\\'){slashes++;continue;}if(c=='"'){b.Append('\\',slashes*2+1);b.Append('"');slashes=0;continue;}b.Append('\\',slashes);slashes=0;b.Append(c);}b.Append('\\',slashes*2);b.Append('"');return b.ToString();}
 static void Check(bool ok){if(!ok)throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());}
 public static Result Run(string program,string[] args,string cwd,string[] environment,int timeout,string mcp){
  if(String.IsNullOrEmpty(mcp))mcp=null;
  var result=new Result();var job=CreateJobObject(IntPtr.Zero,null);Check(job!=IntPtr.Zero);var limits=new Limits();limits.basic.flags=0x2000;Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(limits)));
  var attr=new SA{nLength=Marshal.SizeOf(typeof(SA)),inherit=true};IntPtr outRead=IntPtr.Zero,outWrite=IntPtr.Zero,errRead=IntPtr.Zero,errWrite=IntPtr.Zero,input=IntPtr.Zero,inWrite=IntPtr.Zero,env=IntPtr.Zero;PI pi=new PI();var output=new MemoryStream();var error=new MemoryStream();int bytes=0;
  try{
   Check(CreatePipe(out outRead,out outWrite,ref attr,4096));Check(CreatePipe(out errRead,out errWrite,ref attr,4096));Check(SetHandleInformation(outRead,1,0));Check(SetHandleInformation(errRead,1,0));input=CreateFile("NUL",0x80000000,3,ref attr,3,0x80,IntPtr.Zero);Check(input!=new IntPtr(-1));
   if(mcp!=null){CloseHandle(input);Check(CreatePipe(out input,out inWrite,ref attr,4096));Check(SetHandleInformation(inWrite,1,0));}
   var si=new SI{cb=Marshal.SizeOf(typeof(SI)),flags=0x100,input=input,output=outWrite,error=errWrite};var command=new StringBuilder(Quote(program));foreach(string arg in args)command.Append(" ").Append(Quote(arg));
   Array.Sort(environment,StringComparer.OrdinalIgnoreCase);env=Marshal.StringToHGlobalUni(String.Join("\0",environment)+"\0\0");Check(CreateProcess(program,command,IntPtr.Zero,IntPtr.Zero,true,0x08000404,env,cwd,ref si,out pi));
   if(!AssignProcessToJobObject(job,pi.process)){TerminateProcess(pi.process,1);throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());}
   CloseHandle(outWrite);outWrite=IntPtr.Zero;CloseHandle(errWrite);errWrite=IntPtr.Zero;
   Action<IntPtr,MemoryStream> drain=(handle,stream)=>{var buffer=new byte[8192];int count;while(ReadFile(handle,buffer,buffer.Length,out count,IntPtr.Zero)&&count>0){if(Interlocked.Add(ref bytes,count)>2097152){result.outputLimit=true;TerminateJobObject(job,1);break;}stream.Write(buffer,0,count);}};
   var a=new Thread(()=>{
    if(mcp==null){drain(outRead,output);return;}
    try{
     var json=new JavaScriptSerializer{MaxJsonLength=1048576};var request=json.Deserialize<Dictionary<string,object>>(mcp);
     Action<object> send=(frame)=>{var data=Encoding.UTF8.GetBytes(json.Serialize(frame)+"\n");int written;if(!WriteFile(inWrite,data,data.Length,out written,IntPtr.Zero)||written!=data.Length)throw new IOException();};
     send(new{jsonrpc="2.0",id=1,method="initialize",@params=new{protocolVersion="2025-03-26",capabilities=new{},clientInfo=new{name="Qianji",version="0.20.0"}}});
     var buffer=new byte[8192];int count;var line=new MemoryStream();bool initialized=false;
     while(ReadFile(outRead,buffer,buffer.Length,out count,IntPtr.Zero)&&count>0){
      if(Interlocked.Add(ref bytes,count)>1048576)throw new IOException();
      for(int k=0;k<count;k++){if(buffer[k]!=10){line.WriteByte(buffer[k]);continue;}var text=Encoding.UTF8.GetString(line.ToArray()).Trim();line.SetLength(0);if(text.Length==0)continue;
       var frame=json.Deserialize<Dictionary<string,object>>(text);object id,method;
       if(frame.TryGetValue("method",out method)){if(frame.TryGetValue("id",out id))send(new{jsonrpc="2.0",id=id,error=new{code=-32601,message="Interactive requests require human assistance"}});continue;}
       if(!frame.TryGetValue("id",out id))continue;
       if(Convert.ToString(id)=="1"&&!initialized){if(frame.ContainsKey("error"))throw new IOException();initialized=true;send(new{jsonrpc="2.0",method="notifications/initialized"});send(new{jsonrpc="2.0",id=2,method=request["method"],@params=request["params"]});}
       else if(Convert.ToString(id)=="2"&&initialized){if(frame.ContainsKey("error")||!frame.ContainsKey("result"))throw new IOException();var data=Encoding.UTF8.GetBytes(json.Serialize(frame["result"]));output.Write(data,0,data.Length);TerminateJobObject(job,0);return;}
      }
     }
    }catch{result.outputLimit=true;TerminateJobObject(job,1);}
   });var b=new Thread(()=>drain(errRead,error));a.IsBackground=true;b.IsBackground=true;a.Start();b.Start();ResumeThread(pi.thread);
   if(WaitForSingleObject(pi.process,(uint)timeout)==258){result.timedOut=true;TerminateJobObject(job,1);WaitForSingleObject(pi.process,3000);}uint exit;GetExitCodeProcess(pi.process,out exit);result.exitCode=(int)exit;
   TerminateJobObject(job,1);a.Join(3000);b.Join(3000);result.stdout=Encoding.UTF8.GetString(output.ToArray());result.stderr=Encoding.UTF8.GetString(error.ToArray());return result;
  }finally{if(job!=IntPtr.Zero)CloseHandle(job);if(pi.thread!=IntPtr.Zero)CloseHandle(pi.thread);if(pi.process!=IntPtr.Zero)CloseHandle(pi.process);foreach(var h in new[]{outRead,outWrite,errRead,errWrite,input,inWrite})if(h!=IntPtr.Zero&&h!=new IntPtr(-1))CloseHandle(h);if(env!=IntPtr.Zero)Marshal.FreeHGlobal(env);}
 }
}
'@
$taskEnvironment=@($taskSpec.environment.PSObject.Properties | ForEach-Object {$_.Name+'='+[string]$_.Value})
$taskMcp=if($taskSpec.mcp){ConvertTo-Json -InputObject $taskSpec.mcp -Depth 30 -Compress}else{$null}
$taskResult=[ThreeBodyCommandHost]::Run([string]$taskSpec.program,[string[]]$taskSpec.args,[string]$taskSpec.cwd,[string[]]$taskEnvironment,[int]$taskSpec.timeout,$taskMcp)
$taskResult | ConvertTo-Json -Compress -Depth 5
