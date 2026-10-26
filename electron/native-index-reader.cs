using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.Serialization.Json;
using System.Diagnostics;
using System.Globalization;
using System.Collections.Concurrent;
using System.Threading;
using System.Threading.Tasks;

// Read-only metadata transport. No file-content handles, writes or elevation.
public static class TvNativeIndexReader {
  public sealed class Request { public string root; public int concurrency; public bool profiling; }
  public sealed class Reply { public bool ok, directory, file, abort; public string[] allow; }
  sealed class Frame { public long id, parent; public string path, name; public ulong ino; }
  [StructLayout(LayoutKind.Sequential)] struct StatInfo {
    public long id, creation, access, write, change, allocation, size;
    public uint attributes, tag, links, deviceType, characteristics, reserved;
    public long volume;
    public ulong idLow, idHigh;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct FindData {
    public uint attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME creation, access, write;
    public uint sizeHigh, sizeLow, tag, reserved;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string name;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=14)] public string alternate;
  }
  // One page of a directory listing: identity, exact times and size for every
  // child without resolving each name again. This is what replaced one metadata
  // query per file (measured ~110us each, i.e. minutes on a whole volume).
  [StructLayout(LayoutKind.Sequential)] struct BulkEntry {
    public uint nextEntryOffset, fileIndex;
    public long creation, access, write, change, size, allocationSize;
    public uint attributes, nameLengthBytes, eaSize, reparseTag;
    public ulong idLow, idHigh;
  }
  [StructLayout(LayoutKind.Sequential)] struct BasicInfo { public long creation, access, write, change; public uint attributes, reserved; }
  [StructLayout(LayoutKind.Sequential)] struct StandardInfo { public long allocationSize, size; public uint links; public byte deletePending, directory; }
  [StructLayout(LayoutKind.Sequential)] struct IdentityInfo { public ulong volume, idLow, idHigh; }
  const uint FILE_LIST_DIRECTORY = 0x00000001u, SHARE_ALL = 0x00000007u, OPEN_EXISTING = 3u, BACKUP_SEMANTICS = 0x02000000u;
  const int BasicClass = 0, StandardClass = 1, IdentityClass = 18, BulkClass = 19;
  const int ERROR_NO_MORE_FILES = 18, ERROR_MORE_DATA = 234;
  const int BulkBufferBytes = 256 * 1024;
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandleEx(IntPtr handle, int kind, IntPtr info, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandleEx(IntPtr handle, int kind, out BasicInfo info, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandleEx(IntPtr handle, int kind, out StandardInfo info, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandleEx(IntPtr handle, int kind, out IdentityInfo info, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("api-ms-win-core-file-l2-1-4.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool GetFileInformationByName(string name, int kind, out StatInfo info, uint size);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetFileAttributesW(string name);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern uint GetDriveTypeW(string name);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr FindFirstFileW(string name, out FindData data);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool FindNextFileW(IntPtr handle, out FindData data);
  [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr handle);
  static readonly CultureInfo culture = CultureInfo.InvariantCulture;
  static readonly DataContractJsonSerializer replies = new DataContractJsonSerializer(typeof(Reply));
  static readonly MemoryStream records = new MemoryStream(262144);
  static readonly BinaryWriter recordWriter = new BinaryWriter(records);
  static readonly BinaryWriter output = new BinaryWriter(Console.OpenStandardOutput());
  static readonly object outputGate = new object();
  static readonly object fallbackGate = new object();
  // Ancestor checks are the widest single cost of a whole-volume walk: a path of
  // depth d costs d+1 attribute calls, so a drive with 300k folders paid millions.
  // A folder is only ever entered after its parents were validated and its own
  // reparse attributes were rejected, so a validated folder stays validated for
  // the rest of the walk and only the unchecked tail of a chain needs a call.
  static readonly ConcurrentDictionary<string, byte> trusted = new ConcurrentDictionary<string, byte>(StringComparer.OrdinalIgnoreCase);
  static readonly ConcurrentDictionary<string, uint> driveTypes = new ConcurrentDictionary<string, uint>(StringComparer.OrdinalIgnoreCase);
  static readonly Stopwatch elapsed = new Stopwatch();
  static long nextId = 1, lastProgress;
  static int recordCount;
  static bool profiling;
  static long attributeTicks, attributeCalls, ancestorTicks, ancestorCalls, queryTicks, queryCalls;
  static long enumerationTicks, enumerationCalls, serializeTicks, pipeWriteTicks, pipeReadTicks, replyParseTicks;
  static long fallbackTicks, fallbackCalls, recordLockTicks, outputFrames;
  static long bulkTicks, bulkCalls, bulkEntries;
  static ulong volumeSerial;
  // One unmanaged page per worker thread, reused for every directory listing.
  [ThreadStatic] static IntPtr bulkBuffer;
  static long Tick() { return profiling ? Stopwatch.GetTimestamp() : 0; }
  static void Accumulate(ref long counter, long start) { if (profiling) Interlocked.Add(ref counter, Stopwatch.GetTimestamp() - start); }
  static string Ms(long ticks) { return (ticks * 1000.0 / Stopwatch.Frequency).ToString("R", culture); }
  static void WriteFrame(string value) {
    byte[] bytes = Encoding.UTF8.GetBytes(value);
    WritePacket(1, 0, bytes, bytes.Length);
  }
  static void WritePacket(byte kind, ushort count, byte[] bytes, int length) {
    if (length < 1 || length > 1048576) throw new InvalidDataException();
    long start = Tick();
    lock (outputGate) {
      output.Write(0x31465654u); output.Write(kind); output.Write((byte)0); output.Write(count); output.Write((uint)length);
      output.Write(bytes, 0, length); output.Flush();
    }
    Accumulate(ref pipeWriteTicks, start);
    if (profiling) Interlocked.Increment(ref outputFrames);
  }
  static string Profile() {
    var process = Process.GetCurrentProcess();
    return "{\"measured\":true,\"cumulativeTimingsOverlap\":true,\"attributeCalls\":" + Number(attributeCalls)
      + ",\"ancestorCalls\":" + Number(ancestorCalls) + ",\"queryCalls\":" + Number(queryCalls)
      + ",\"enumerationCalls\":" + Number(enumerationCalls) + ",\"fallbackCalls\":" + Number(fallbackCalls)
      + ",\"bulkCalls\":" + Number(bulkCalls) + ",\"bulkEntries\":" + Number(bulkEntries)
      + ",\"outputFramesBeforeDone\":" + Number(outputFrames)
      + ",\"attributeMs\":" + Ms(attributeTicks) + ",\"ancestorMs\":" + Ms(ancestorTicks)
      + ",\"metadataQueryMs\":" + Ms(queryTicks) + ",\"enumerationMs\":" + Ms(enumerationTicks)
      + ",\"bulkMs\":" + Ms(bulkTicks)
      + ",\"serializationMs\":" + Ms(serializeTicks) + ",\"pipeWriteMs\":" + Ms(pipeWriteTicks)
      + ",\"pipeReplyWaitMs\":" + Ms(pipeReadTicks) + ",\"replyParseMs\":" + Ms(replyParseTicks)
      + ",\"fallbackMs\":" + Ms(fallbackTicks) + ",\"recordLockWaitMs\":" + Ms(recordLockTicks)
      + ",\"helperCpuMs\":" + process.TotalProcessorTime.TotalMilliseconds.ToString("R", culture)
      + ",\"helperPeakWorkingSetBytes\":" + Number(process.PeakWorkingSet64) + "}";
  }
  static string Native(string path) { return "\\\\?\\" + path; }
  static string Number(long value) { return value.ToString(culture); }
  static string Quote(string value) {
    // Names and paths almost never need escaping; scanning first avoids building a
    // second string for every one of the million-plus entries in a volume walk.
    bool plain = true;
    for (int i = 0; i < value.Length; i++) {
      char c = value[i];
      if (c == '"' || c == '\\' || c < 32 || Char.IsSurrogate(c)) { plain = false; break; }
    }
    if (plain) return "\"" + value + "\"";
    var result = new StringBuilder(value.Length + 2); result.Append('"');
    foreach (char c in value) {
      if (c == '"' || c == '\\') result.Append('\\').Append(c);
      else if (c < 32 || Char.IsSurrogate(c)) result.Append("\\u").Append(((int)c).ToString("x4", culture));
      else result.Append(c);
    }
    return result.Append('"').ToString();
  }
  static Reply ReadReply() {
    long start = Tick();
    string line = Console.ReadLine();
    Accumulate(ref pipeReadTicks, start); start = Tick();
    if (line == null) throw new OperationCanceledException();
    Reply value;
    using (var input = new MemoryStream(Encoding.UTF8.GetBytes(line))) value = (Reply)replies.ReadObject(input);
    Accumulate(ref replyParseTicks, start);
    if (value.abort) throw new OperationCanceledException();
    return value;
  }
  static void Flush() {
    lock (records) {
      if (recordCount == 0) return;
      WritePacket(2, (ushort)recordCount, records.GetBuffer(), (int)records.Length);
      records.SetLength(0); records.Position = 0; recordCount = 0;
    }
  }
  static void Add(string value) {
    long start = Tick();
    lock (records) {
      Accumulate(ref recordLockTicks, start);
      Flush();
      WriteFrame("{\"type\":\"entries\",\"items\":[" + value + "]}");
    }
  }
  static void Issue(string path, int error, bool child) {
    Add("{\"type\":\"issue\",\"path\":" + Quote(path) + ",\"error\":" + Number(error) + ",\"child\":" + (child ? "true" : "false") + "}");
  }
  static void Skipped(string path) { Add("{\"type\":\"skipped\",\"path\":" + Quote(path) + "}"); }
  static bool LocalAttributes(string path, out uint attributes, out int error) {
    long start = Tick(); if (profiling) Interlocked.Increment(ref attributeCalls);
    attributes = GetFileAttributesW(Native(path));
    error = attributes == UInt32.MaxValue ? Marshal.GetLastWin32Error() : ((attributes & 0x541400) != 0 ? -1 : 0);
    Accumulate(ref attributeTicks, start);
    return error == 0;
  }
  static bool Ancestors(string path, out int error) {
    long start = Tick(); if (profiling) Interlocked.Increment(ref ancestorCalls);
    try {
    error = 0;
    string drive = path.Substring(0, 3);
    if (driveTypes.GetOrAdd(drive, value => GetDriveTypeW(value)) == 4) { error = -1; return false; }
    var chain = new List<string>(); string current = path;
    while (true) {
      if (trusted.ContainsKey(current)) break;
      chain.Add(current);
      if (current.Length <= 3) break;
      int end = current.LastIndexOf('\\');
      current = end <= 2 ? current.Substring(0,3) : current.Substring(0,end);
    }
    for (int i = chain.Count - 1; i >= 0; i--) {
      uint attributes;
      if (!LocalAttributes(chain[i], out attributes, out error)) return false;
      trusted.TryAdd(chain[i], 0);
    }
    return true;
    } finally { Accumulate(ref ancestorTicks, start); }
  }
  static bool Query(string path, out StatInfo info) {
    long start = Tick(); if (profiling) Interlocked.Increment(ref queryCalls);
    try {
    return GetFileInformationByName(Native(path), 3, out info, (uint)Marshal.SizeOf(typeof(StatInfo))) && (info.deviceType == 7 || info.deviceType == 2)
      && CompatibleTime(info.creation) && CompatibleTime(info.write) && CompatibleTime(info.change);
    } finally { Accumulate(ref queryTicks, start); }
  }
  // Keep exceptional timestamps on the existing runtime's path. Some Node builds
  // represent out-of-range seconds differently in bigint Stats and action guards.
  static bool CompatibleTime(long value) { return value >= 116444736000000000L && value <= 137919572470000000L; }
  static string Stat(StatInfo info) {
    // libuv reports the low 32 bits of the volume serial and an unsigned file ID.
    return "[" + Quote(((ulong)info.volume & 0xffffffffUL).ToString(culture)) + "," + Quote(unchecked((ulong)info.id).ToString(culture)) + "," + Quote(Number(info.size)) + "," + Quote(info.links.ToString(culture)) + "," + Quote(Number(info.creation)) + "," + Quote(Number(info.write)) + "," + Quote(Number(info.change)) + "]";
  }
  static void Entry(Frame frame, StatInfo info, bool fresh) {
    WriteEntry(frame, (uint)((ulong)info.volume & 0xffffffffUL), unchecked((ulong)info.id), info.size, info.links, info.creation, info.write, info.change, info.attributes, fresh);
  }
  // A directory listing reports the same fields as one metadata query except the
  // link count, which is derived afterwards from how many names share an identity.
  static void EntryValues(Frame frame, ulong ino, long size, uint links, long birth, long mtime, long ctime, uint attributes, bool fresh) {
    WriteEntry(frame, (uint)volumeSerial, ino, size, links, birth, mtime, ctime, attributes, fresh);
  }
  static void WriteName(string name) {
    if (name.Length < 1 || name.Length > UInt16.MaxValue) throw new InvalidDataException();
    recordWriter.Write((ushort)name.Length);
    // Encoding.Unicode replaces unpaired surrogates; write the original code units.
    foreach (char c in name) recordWriter.Write((ushort)c);
  }
  static void WriteEntry(Frame frame, uint dev, ulong ino, long size, uint links, long birth, long mtime, long ctime, uint attributes, bool fresh) {
    // The name travels with the frame: splitting the path again would both cost a scan
    // per entry and throw on names Windows permits through \\?\ but Path rejects.
    string name = frame.parent == 0 ? frame.path : (frame.name ?? Path.GetFileName(frame.path));
    long start = Tick();
    lock (records) {
      Accumulate(ref recordLockTicks, start); start = Tick();
      if (recordCount > 0 && records.Length + 71 + name.Length * 2 > 1048576) Flush();
      recordWriter.Write((byte)(fresh ? 1 : 0)); recordWriter.Write((ulong)frame.id); recordWriter.Write((ulong)frame.parent); WriteName(name);
      recordWriter.Write(attributes); recordWriter.Write(dev); recordWriter.Write(ino); recordWriter.Write(size); recordWriter.Write(links);
      recordWriter.Write(birth); recordWriter.Write(mtime); recordWriter.Write(ctime);
      recordCount++; Accumulate(ref serializeTicks, start);
      if (recordCount >= 512 || records.Length >= 262144) Flush();
    }
  }
  static Reply Fallback(Frame frame, bool fresh) {
    long start = Tick(); if (profiling) Interlocked.Increment(ref fallbackCalls);
    try {
    lock (fallbackGate) {
      Flush();
      WriteFrame("{\"type\":\"fallback\",\"id\":" + Number(frame.id) + ",\"parent\":" + Number(frame.parent) + ",\"path\":" + Quote(frame.path) + ",\"fresh\":" + (fresh ? "true" : "false") + "}");
      return ReadReply();
    }
    } finally { Accumulate(ref fallbackTicks, start); }
  }
  static void Discover(Frame parent, List<FindData> children, ConcurrentBag<Frame> pending, int childConcurrency) {
    int error;
    if (!Ancestors(parent.path, out error)) { Issue(parent.path, error, false); return; }
    Parallel.For(0, children.Count, new ParallelOptions { MaxDegreeOfParallelism = childConcurrency }, index => {
      FindData data = children[index];
      var frame = new Frame { id = Interlocked.Increment(ref nextId), parent = parent.id, path = parent.path.TrimEnd('\\') + "\\" + data.name, name = data.name };
      if ((data.attributes & 0x400) != 0 && (data.tag == 0xa0000003 || data.tag == 0xa000000c)) { Skipped(frame.path); return; }
      // The directory enumeration already carries attributes and the reparse tag;
      // a separate attribute call per child cost another ~116us and only repeated
      // what the exact metadata query below reports (including the protected mask).
      StatInfo info;
      if (!Query(frame.path, out info)) {
        var reply = Fallback(frame, false);
        if (reply.ok && reply.directory) pending.Add(frame);
        return;
      }
      if ((info.attributes & 0x541400) != 0) { Issue(frame.path, -1, true); return; }
      frame.ino = unchecked((ulong)info.id);
      Entry(frame, info, false);
      if ((info.attributes & 0x10) != 0) pending.Add(frame);
    });
  }
  // Read one directory through a single handle. Returns false only when nothing was
  // reported yet, so a failed attempt can always be retried by the per-name path.
  static bool Bulk(Frame frame, ConcurrentBag<Frame> pending) {
    string plain = frame.path.Length > 3 ? frame.path.TrimEnd('\\') : frame.path;
    IntPtr handle = CreateFileW(Native(plain), FILE_LIST_DIRECTORY, SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, BACKUP_SEMANTICS, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return false;
    try {
      if (bulkBuffer == IntPtr.Zero) bulkBuffer = Marshal.AllocHGlobal(BulkBufferBytes);
      BasicInfo basic;
      if (!GetFileInformationByHandleEx(handle, BasicClass, out basic, (uint)Marshal.SizeOf(typeof(BasicInfo)))) return false;
      // Validate the handle that will be listed, not the name that was discovered:
      // a folder replaced by a link after discovery is refused here.
      if ((basic.attributes & 0x541400) != 0) { Issue(frame.path, -1, false); return true; }
      if ((basic.attributes & 0x10) == 0) { Skipped(frame.path); return true; }
      IdentityInfo identity;
      if (!GetFileInformationByHandleEx(handle, IdentityClass, out identity, (uint)Marshal.SizeOf(typeof(IdentityInfo)))) return false;
      if (frame.ino != 0 && identity.idLow != frame.ino) { Issue(frame.path, -1, false); return true; }
      StandardInfo standard;
      if (!GetFileInformationByHandleEx(handle, StandardClass, out standard, (uint)Marshal.SizeOf(typeof(StandardInfo)))) return false;
      trusted.TryAdd(frame.path, 0);
      EntryValues(frame, identity.idLow, standard.size, standard.links, basic.creation, basic.write, basic.change, basic.attributes, true);
      string prefix = frame.path.TrimEnd('\\') + "\\";
      while (true) {
        long started = Tick(); if (profiling) Interlocked.Increment(ref bulkCalls);
        bool more = GetFileInformationByHandleEx(handle, BulkClass, bulkBuffer, BulkBufferBytes);
        int error = more ? 0 : Marshal.GetLastWin32Error();
        Accumulate(ref bulkTicks, started);
        if (!more) { if (error != ERROR_NO_MORE_FILES) Issue(frame.path, error, false); break; }
        int offset = 0;
        while (true) {
          IntPtr at = new IntPtr(bulkBuffer.ToInt64() + offset);
          uint attributes = unchecked((uint)Marshal.ReadInt32(at, 56));
          uint reparseTag = unchecked((uint)Marshal.ReadInt32(at, 68));
          ulong ino = unchecked((ulong)Marshal.ReadInt64(at, 72));
          string name = Marshal.PtrToStringUni(new IntPtr(at.ToInt64() + 88), Marshal.ReadInt32(at, 60) / 2);
          if (name != "." && name != "..") {
            if (profiling) Interlocked.Increment(ref bulkEntries);
            var child = new Frame { id = Interlocked.Increment(ref nextId), parent = frame.id, path = prefix + name, name = name, ino = ino };
            if ((attributes & 0x400) != 0 && (reparseTag == 0xa0000003 || reparseTag == 0xa000000c)) Skipped(child.path);
            else if ((attributes & 0x541400) != 0) Issue(child.path, -1, true);
            else {
              long birth = Marshal.ReadInt64(at, 8), write = Marshal.ReadInt64(at, 24), change = Marshal.ReadInt64(at, 32), size = Marshal.ReadInt64(at, 40);
              if (CompatibleTime(birth) && CompatibleTime(write) && CompatibleTime(change)) {
                EntryValues(child, ino, size, 1, birth, write, change, attributes, false);
                if ((attributes & 0x10) != 0) pending.Add(child);
              }
              else {
                var reply = Fallback(child, false);
                if (reply.ok && reply.directory) pending.Add(child);
              }
            }
          }
          int next = Marshal.ReadInt32(at, 0);
          if (next == 0) break;
          offset += next;
        }
      }
      return true;
    } finally { CloseHandle(handle); }
  }
  static void Enumerate(Frame frame, ConcurrentBag<Frame> pending, int childConcurrency) {
    if (Bulk(frame, pending)) return;
    Legacy(frame, pending, childConcurrency);
  }
  static void Legacy(Frame frame, ConcurrentBag<Frame> pending, int childConcurrency) {
    // The exact metadata query below reports the same protected attributes as the
    // ancestor attribute walk did for this folder, so the walk is only needed for
    // the fallback path where the query is unavailable.
    StatInfo info;
    int error;
    if (!Query(frame.path, out info)) {
      if (!Ancestors(frame.path, out error)) { Issue(frame.path, error, false); return; }
      var reply = Fallback(frame, true); if (!reply.ok || !reply.directory) return;
      if (!Ancestors(frame.path, out error)) { Issue(frame.path, error, false); return; }
    }
    else {
      if ((info.attributes & 0x541400) != 0) { Issue(frame.path, -1, false); return; }
      if ((info.attributes & 0x10) == 0) { Skipped(frame.path); return; }
      // Verified: this folder is a real directory and none of the protected
      // attributes apply, so the ancestor walk below is a lookup from here on.
      trusted.TryAdd(frame.path, 0);
      Entry(frame, info, true);
    }
    FindData data;
    long enumerationStart = Tick(); if (profiling) Interlocked.Increment(ref enumerationCalls);
    IntPtr handle = FindFirstFileW(Native(frame.path.TrimEnd('\\') + "\\*"), out data);
    error = handle == new IntPtr(-1) ? Marshal.GetLastWin32Error() : 0;
    Accumulate(ref enumerationTicks, enumerationStart);
    if (handle == new IntPtr(-1)) {
      uint attributes;
      if (error != 2) Issue(frame.path, error, false);
      else if (!LocalAttributes(frame.path, out attributes, out error)) Issue(frame.path, error, false);
      return;
    }
    try {
      var children = new List<FindData>(128);
      while (true) {
        if (data.name != "." && data.name != "..") children.Add(data);
        if (children.Count == 128) { Discover(frame, children, pending, childConcurrency); children.Clear(); }
        enumerationStart = Tick(); if (profiling) Interlocked.Increment(ref enumerationCalls);
        bool found = FindNextFileW(handle, out data);
        error = found ? 0 : Marshal.GetLastWin32Error();
        Accumulate(ref enumerationTicks, enumerationStart);
        if (!found) {
          if (error != 18) Issue(frame.path, error, false);
          break;
        }
      }
      if (children.Count != 0) Discover(frame, children, pending, childConcurrency);
    } finally { enumerationStart = Tick(); FindClose(handle); Accumulate(ref enumerationTicks, enumerationStart); }
  }
  public static void Serve() {
    try {
      Request request;
      using (var input = new MemoryStream(Encoding.UTF8.GetBytes(Console.ReadLine()))) request = (Request)new DataContractJsonSerializer(typeof(Request)).ReadObject(input);
      profiling = request.profiling;
      if (request.root == null || request.root.Length < 3 || !Char.IsLetter(request.root[0]) || request.root.Substring(1,2) != ":\\" || request.root.IndexOf('\0') >= 0 || request.concurrency < 1 || request.concurrency > 8) throw new ArgumentException();
      int error;
      StatInfo initial;
      if (!Ancestors(request.root, out error) || !Query(request.root, out initial) || (initial.attributes & 0x10) == 0) { WriteFrame("{\"type\":\"unsupported\"}"); return; }
      WriteFrame("{\"type\":\"ready\",\"attributes\":" + initial.attributes.ToString(culture) + ",\"stat\":" + Stat(initial) + "}");
      if (!ReadReply().ok) return;
      volumeSerial = (ulong)initial.volume & 0xffffffffUL;
      elapsed.Start();
      var pending = new List<Frame> { new Frame { id = 1, parent = 0, path = request.root, ino = unchecked((ulong)initial.id) } };
      while (pending.Count != 0) {
        int count = 0, length = 0;
        for (int i = pending.Count - 1; i >= 0 && count < 192; i--) {
          if (count != 0 && length + pending[i].path.Length > 131072) break;
          length += pending[i].path.Length; count++;
        }
        int offset = pending.Count - count;
        var batch = pending.GetRange(offset, count); pending.RemoveRange(offset, count);
        Flush();
        long serializationStart = Tick();
        var query = new StringBuilder("{\"type\":\"authorize\",\"directories\":[");
        for (int i = 0; i < count; i++) { if (i != 0) query.Append(','); query.Append("{\"id\":").Append(Number(batch[i].id)).Append(",\"path\":").Append(Quote(batch[i].path)).Append('}'); }
        string authorization = query.Append("]}").ToString(); Accumulate(ref serializeTicks, serializationStart); WriteFrame(authorization);
        var reply = ReadReply();
        if (reply.allow == null || reply.allow.Length != count) throw new ArgumentException();
        var discovered = new ConcurrentBag<Frame>();
        int directoryConcurrency = Math.Min(request.concurrency, count);
        int childConcurrency = Math.Max(1, request.concurrency / directoryConcurrency);
        Parallel.For(0, count, new ParallelOptions { MaxDegreeOfParallelism = directoryConcurrency }, i => {
          if (reply.allow[i] == "") Enumerate(batch[i], discovered, childConcurrency);
          else if (reply.allow[i] != "EXCLUDED") Issue(batch[i].path, -1, false);
        });
        pending.AddRange(discovered.ToArray());
        if (elapsed.ElapsedMilliseconds - lastProgress >= 200) {
          Flush(); WriteFrame("{\"type\":\"progress\",\"pendingDirectories\":" + Number(pending.Count) + "}"); lastProgress = elapsed.ElapsedMilliseconds;
        }
      }
      Flush(); WriteFrame(profiling ? "{\"type\":\"done\",\"profile\":" + Profile() + "}" : "{\"type\":\"done\"}");
    } catch (DllNotFoundException) { WriteFrame("{\"type\":\"unsupported\"}"); }
    catch (EntryPointNotFoundException) { WriteFrame("{\"type\":\"unsupported\"}"); }
    catch (OperationCanceledException) { }
    catch { try { WriteFrame("{\"type\":\"error\"}"); } catch { } }
  }
}
