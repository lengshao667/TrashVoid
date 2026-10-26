$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class TvChangeJournal {
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr x,uint d,uint f,IntPtr t);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool DeviceIoControl(SafeFileHandle h,uint c,byte[] i,int n,byte[] o,int l,out int r,IntPtr x);
  [DllImport("kernel32.dll",SetLastError=true)] static extern SafeFileHandle OpenFileById(SafeFileHandle h,ref FileId id,uint a,uint s,IntPtr x,uint f);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder p,uint n,uint f);
  [StructLayout(LayoutKind.Explicit,Size=24)] struct FileId { [FieldOffset(0)] public uint size; [FieldOffset(4)] public uint type; [FieldOffset(8)] public ulong value; }
  public sealed class Point { public string id,first,next; }
  public sealed class Row { public string id,parent,name; public uint reason; public bool directory; }
  public sealed class Page { public string next; public Row[] rows; }
  public sealed class Location { public string id,path; public int error; }
  static SafeFileHandle Volume(string root) {
    if(root==null || root.Length!=3 || !Char.IsLetter(root[0]) || root.Substring(1)!=":\\") throw new Exception("Invalid volume");
    // Directory handle + unprivileged read: no raw-volume read, elevation or writes.
    var h=CreateFile(root,0,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero);
    if(h.IsInvalid) { int e=Marshal.GetLastWin32Error(); h.Dispose(); throw new Win32Exception(e); } return h;
  }
  static byte[] Control(SafeFileHandle h,uint code,byte[] input,int size,out int length) {
    var output=new byte[size]; if(!DeviceIoControl(h,code,input,input==null?0:input.Length,output,size,out length,IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error()); return output;
  }
  public static Point Query(string root) { using(var h=Volume(root)) { int n; var b=Control(h,0x900f4,null,128,out n); if(n<56) throw new Exception("Invalid journal point"); return new Point { id=BitConverter.ToUInt64(b,0).ToString(),first=Math.Max(BitConverter.ToInt64(b,8),BitConverter.ToInt64(b,24)).ToString(),next=BitConverter.ToInt64(b,16).ToString() }; } }
  public static Page Read(string root,string id,string start,string end) {
    long until=Int64.Parse(end); var input=new byte[48]; Array.Copy(BitConverter.GetBytes(Int64.Parse(start)),0,input,0,8); Array.Copy(BitConverter.GetBytes(UInt32.MaxValue),0,input,8,4); Array.Copy(BitConverter.GetBytes(UInt64.Parse(id)),0,input,32,8); input[40]=2; input[42]=2;
    using(var h=Volume(root)) { int n; var b=Control(h,0x903ab,input,131072,out n); if(n<8) throw new Exception("Invalid journal page");
      var rows=new List<Row>(); int p=8;
      while(p<n) { if(n-p<60) throw new Exception("Truncated journal record"); int length=BitConverter.ToInt32(b,p); if(length<60 || length>n-p || BitConverter.ToUInt16(b,p+4)!=2) throw new Exception("Unsupported journal record");
        long usn=BitConverter.ToInt64(b,p+24); if(usn>=until) break;
        int size=BitConverter.ToUInt16(b,p+56), offset=BitConverter.ToUInt16(b,p+58); if((size&1)!=0 || offset<60 || offset+size>length) throw new Exception("Invalid journal name");
        rows.Add(new Row { id=BitConverter.ToUInt64(b,p+8).ToString(),parent=BitConverter.ToUInt64(b,p+16).ToString(),name=Encoding.Unicode.GetString(b,p+offset,size),reason=BitConverter.ToUInt32(b,p+40),directory=(BitConverter.ToUInt32(b,p+52)&16)!=0 }); p+=length;
      }
      return new Page { next=Math.Min(BitConverter.ToInt64(b,0),until).ToString(),rows=rows.ToArray() };
    }
  }
  public static Location[] Resolve(string root,string[] ids) {
    var result=new List<Location>(); using(var volume=Volume(root)) foreach(var text in ids) {
      var descriptor=new FileId { size=24,type=0,value=UInt64.Parse(text) }; var row=new Location { id=text };
      using(var h=OpenFileById(volume,ref descriptor,0,7,IntPtr.Zero,0x02200000)) {
        if(h.IsInvalid) row.error=Marshal.GetLastWin32Error(); else { var buffer=new StringBuilder(32768); uint n=GetFinalPathNameByHandle(h,buffer,32768,0); if(n==0 || n>=32768) row.error=Marshal.GetLastWin32Error(); else { row.path=buffer.ToString(); if(row.path.StartsWith("\\\\?\\")) row.path=row.path.Substring(4); } }
      } result.Add(row);
    } return result.ToArray();
  }
}
'@
while ($line = [Console]::ReadLine()) {
  $request = $null
  try {
    $request = $line | ConvertFrom-Json
    if ($request.root -notmatch '^[a-zA-Z]:\\$') { throw 'Invalid volume' }
    switch ($request.action) {
      'query' { $value = [TvChangeJournal]::Query($request.root) }
      'read' { $value = [TvChangeJournal]::Read($request.root,$request.journal,$request.start,$request.end) }
      'resolve' { if (@($request.ids).Count -gt 256) { throw 'Too many file identities' }; $value = @([TvChangeJournal]::Resolve($request.root,[string[]]$request.ids)) }
      default { throw 'Invalid journal operation' }
    }
    @{id=$request.id;value=$value} | ConvertTo-Json -Depth 6 -Compress | ForEach-Object { [Console]::WriteLine($_) }
  } catch {
    $native = $_.Exception
    while ($native.InnerException) { $native = $native.InnerException }
    @{id=$request.id;error=$native.Message;code=$(if ($native -is [ComponentModel.Win32Exception]) {$native.NativeErrorCode} else {0})} | ConvertTo-Json -Compress | ForEach-Object { [Console]::WriteLine($_) }
  }
}
