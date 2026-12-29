using System;
using System.IO;
using System.Text;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Runtime.InteropServices;
using System.ComponentModel;
using System.Collections.Generic;

class Restricted {
    [StructLayout(LayoutKind.Sequential)] struct Sid {public IntPtr ptr;public uint attrs;}
    [StructLayout(LayoutKind.Sequential)] struct Start {
        public int size; public IntPtr reserved, desktop, title;
        public int x,y,w,h,cols,rows,fill,flags;
        public short show,bytes; public IntPtr extra,input,output,error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {public IntPtr process,thread;public uint pid,tid;}
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool CreateRestrictedToken(IntPtr token,uint flags,int disable,IntPtr ids,int remove,IntPtr priv,int count,[In] Sid[] restrict,out IntPtr result);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcessAsUser(IntPtr token,string exe,StringBuilder args,IntPtr p,IntPtr t,bool inherit,uint flags,IntPtr env,string cwd,ref Start start,out ProcessInfo info);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr p,uint ms);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr t);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr p,out int code);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr p,uint code);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int level,IntPtr data,int size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr p);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr p);
    static Sid ToSid(SecurityIdentifier id){
      byte[] raw=new byte[id.BinaryLength];id.GetBinaryForm(raw,0);
      var value=new Sid{ptr=Marshal.AllocHGlobal(raw.Length)};
      Marshal.Copy(raw,0,value.ptr,raw.Length);return value;
    }
    [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr h,int kind,IntPtr data,int length,out int ret);
    [DllImport("advapi32.dll",SetLastError=true)]static extern bool SetTokenInformation(IntPtr token,int kind,ref IntPtr info,int length);
    static void DefaultAccess(IntPtr token, SecurityIdentifier user,SecurityIdentifier sid){
        var sd=new RawSecurityDescriptor("D:(A;;GA;;;SY)(A;;GA;;;"+user.Value+")(A;;GA;;;"+sid.Value+")");
        var acl=sd.DiscretionaryAcl;
        var bytes=new byte[acl.BinaryLength];acl.GetBinaryForm(bytes,0);
        var p=Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes,0,p,bytes.Length);
        Check(SetTokenInformation(token,6,ref p,IntPtr.Size));
    }
    static void Check(bool ok){if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error());}
    static void Inspect(string root){
        if((File.GetAttributes(root)&FileAttributes.ReparsePoint)!=0)throw new IOException();
        if(Directory.Exists(root))foreach(var path in Directory.EnumerateFileSystemEntries(root))Inspect(path);
    }
    static string Quote(string input){
        var result=new StringBuilder("\"");int slashes=0;
        foreach(char c in input){
            if(c=='\\'){slashes++;continue;}
            result.Append('\\',c=='"'?slashes*2+1:slashes).Append(c);slashes=0;
        }
        return result.Append('\\',slashes*2).Append('"').ToString();
    }
    static int Main(string[] args){
        var roots=new List<string>();
        var sid=new SecurityIdentifier("S-1-5-21-"+BitConverter.ToUInt32(Guid.NewGuid().ToByteArray(),0)+"-"+BitConverter.ToUInt32(Guid.NewGuid().ToByteArray(),0)+"-"+BitConverter.ToUInt32(Guid.NewGuid().ToByteArray(),0)+"-1001");
        var rule=new FileSystemAccessRule(sid,FileSystemRights.Modify,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow);
        IntPtr job=IntPtr.Zero;
        try{
            if(args.Length<3||!Path.IsPathRooted(args[1])||!Path.IsPathRooted(args[2]))return 125;
            var cwd=Environment.CurrentDirectory;
            var dirs=new List<string>{args[1]};
            if(args[0]=="workspace-write"){
                if(!Path.GetFileName(cwd).StartsWith("worker-"))return 125;
                dirs.Add(cwd);
            }else if(args[0]!="read-only")return 125;
            foreach(var dir in dirs){
                for(var parent=new DirectoryInfo(dir);parent!=null;parent=parent.Parent)
                    if((parent.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException();
                Inspect(dir);
                var acl=Directory.GetAccessControl(dir);acl.AddAccessRule(rule);roots.Add(dir);Directory.SetAccessControl(dir,acl);
            }
            IntPtr token;
            using(var user=WindowsIdentity.GetCurrent()){
                int length;var buf=Marshal.AllocHGlobal(4096);
                Check(GetTokenInformation(user.Token,28,buf,4096,out length));
                if(Marshal.ReadInt32(buf)!=1)return 125;
                var logon=new SecurityIdentifier(Marshal.ReadIntPtr(buf,IntPtr.Size));
                if(!logon.Value.StartsWith("S-1-5-5-"))return 125;
                var restrict=new Sid[]{ToSid(sid),ToSid(logon),ToSid(new SecurityIdentifier("S-1-5-12"))};
                Check(CreateRestrictedToken(user.Token,10,0,IntPtr.Zero,0,IntPtr.Zero,restrict.Length,restrict,out token));
                DefaultAccess(token,user.User,sid);
            }
            job=CreateJobObject(IntPtr.Zero,null);Check(job!=IntPtr.Zero);
            int size=IntPtr.Size==8?144:112;
            IntPtr limits=Marshal.AllocHGlobal(size);
            Marshal.Copy(new byte[size],0,limits,size);Marshal.WriteInt32(limits,16,0x2000);
            Check(SetInformationJobObject(job,9,limits,size));
            var start=new Start{desktop=Marshal.StringToHGlobalUni(@"winsta0\default"),size=Marshal.SizeOf(typeof(Start)),flags=256,input=GetStdHandle(-10),output=GetStdHandle(-11),error=GetStdHandle(-12)};
            var cmd=new StringBuilder();
            for(int i=2;i<args.Length;i++)cmd.Append(Quote(args[i])).Append(" ");
            ProcessInfo pi;
            Check(CreateProcessAsUser(token,args[2],cmd,IntPtr.Zero,IntPtr.Zero,true,0x08000004,IntPtr.Zero,cwd,ref start,out pi));
            try{
                Check(AssignProcessToJobObject(job,pi.process));
                Check(ResumeThread(pi.thread)!=uint.MaxValue);
                Check(WaitForSingleObject(pi.process,uint.MaxValue)==0);
                int code;Check(GetExitCodeProcess(pi.process,out code));return code;
            }finally{TerminateProcess(pi.process,125);}
        }catch(Exception e){Console.Error.WriteLine("Restricted: "+e.GetType().Name+" "+e.Message+" "+e.StackTrace);return 125;}
        finally{
            if(job!=IntPtr.Zero)CloseHandle(job);
            foreach(var dir in roots)try{
                var acl=Directory.GetAccessControl(dir);acl.RemoveAccessRuleSpecific(rule);Directory.SetAccessControl(dir,acl);
            }catch{Console.Error.WriteLine("Temporary access cleanup failed");}
        }
    }
}
