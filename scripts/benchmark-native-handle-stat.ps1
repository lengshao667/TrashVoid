$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class TvHandleStatBenchmark {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long creation, access, write, change; public uint attributes; }
  [StructLayout(LayoutKind.Sequential)] struct Identity { public ulong volume, low, high; }
  [StructLayout(LayoutKind.Sequential)] struct Status { public IntPtr status; public UIntPtr information; }
  [StructLayout(LayoutKind.Sequential)] struct Stat { public long id, creation, access, write, change, allocation, size; public uint attributes, tag, links, effective; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandleEx(IntPtr handle, int kind, out Basic data, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandleEx(IntPtr handle, int kind, out Identity data, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationFile(IntPtr handle, out Status status, out Stat data, uint size, int informationClass);
  public static string Run(string root) {
    string[] dirs = Directory.GetDirectories(root); IntPtr[] handles = new IntPtr[dirs.Length];
    try {
      for (int i = 0; i < dirs.Length; i++) {
        handles[i] = CreateFileW(dirs[i], 1, 7, IntPtr.Zero, 3, 0x02000000u | 0x00200000u | 0x00100000u, IntPtr.Zero);
        if (handles[i] == new IntPtr(-1)) throw new Exception("fixture handle failed: " + Marshal.GetLastWin32Error());
      }
      foreach (IntPtr h in handles) {
        Basic b; Identity id; Status io; Stat s;
        if (!GetFileInformationByHandleEx(h, 0, out b, (uint)Marshal.SizeOf(typeof(Basic))) || !GetFileInformationByHandleEx(h, 18, out id, (uint)Marshal.SizeOf(typeof(Identity)))) throw new Exception("existing query failed");
        int code = NtQueryInformationFile(h, out io, out s, (uint)Marshal.SizeOf(typeof(Stat)), 68);
        if (code < 0) return "{\"supported\":false,\"status\":" + code + "}";
        if ((ulong)s.id != id.low || id.high != 0 || s.creation != b.creation || s.write != b.write || s.change != b.change || s.attributes != b.attributes) throw new Exception("metadata mismatch");
      }
      StringBuilder result = new StringBuilder("{\"supported\":true,\"fixtureDirectories\":" + dirs.Length + ",\"queriesPerRun\":50000,\"fieldsMatch\":true,\"containsVolumeSerial\":false,\"runs\":[");
      string[] modes = { "existing", "stat", "stat", "existing", "existing", "stat" };
      for (int r = 0; r < modes.Length; r++) {
        Stopwatch watch = Stopwatch.StartNew();
        for (int i = 0; i < 50000; i++) {
          IntPtr h = handles[i % handles.Length];
          if (modes[r] == "existing") { Basic b; Identity id; if (!GetFileInformationByHandleEx(h, 0, out b, (uint)Marshal.SizeOf(typeof(Basic))) || !GetFileInformationByHandleEx(h, 18, out id, (uint)Marshal.SizeOf(typeof(Identity)))) throw new Exception("existing failed"); }
          else { Status io; Stat s; if (NtQueryInformationFile(h, out io, out s, (uint)Marshal.SizeOf(typeof(Stat)), 68) < 0) throw new Exception("stat failed"); }
        }
        watch.Stop(); if (r > 0) result.Append(',');
        result.Append("{\"mode\":\"").Append(modes[r]).Append("\",\"ms\":").Append(watch.ElapsedMilliseconds).Append('}');
      }
      result.Append("],\"openQueriesPerRun\":10000,\"openRuns\":[");
      string[] openModes = { "existing", "protected", "protected", "existing" };
      for (int r = 0; r < openModes.Length; r++) {
        Stopwatch watch = Stopwatch.StartNew();
        uint flags = 0x02000000u | (openModes[r] == "protected" ? 0x00200000u | 0x00100000u : 0u);
        for (int i = 0; i < 10000; i++) {
          IntPtr h = CreateFileW(dirs[i % dirs.Length], 1, 7, IntPtr.Zero, 3, flags, IntPtr.Zero);
          if (h == new IntPtr(-1)) throw new Exception("fixture reopen failed: " + Marshal.GetLastWin32Error());
          CloseHandle(h);
        }
        watch.Stop(); if (r > 0) result.Append(',');
        result.Append("{\"mode\":\"").Append(openModes[r]).Append("\",\"ms\":").Append(watch.ElapsedMilliseconds).Append('}');
      }
      return result.Append("]}").ToString();
    } finally { foreach (IntPtr h in handles) if (h != IntPtr.Zero && h != new IntPtr(-1)) CloseHandle(h); }
  }
}
'@
$parent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$base = Join-Path $parent ('tv-handle-stat-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $base | Out-Null
try {
  1..128 | ForEach-Object { New-Item -ItemType Directory -Path (Join-Path $base ('folder-' + $_)) | Out-Null }
  [TvHandleStatBenchmark]::Run($base)
} finally {
  $resolved = (Resolve-Path -LiteralPath $base).Path
  if ([IO.Path]::GetDirectoryName($resolved).TrimEnd('\') -ne $parent.TrimEnd('\') -or -not [IO.Path]::GetFileName($resolved).StartsWith('tv-handle-stat-')) { throw 'Benchmark cleanup target changed; preserving it.' }
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
