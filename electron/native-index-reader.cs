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
  public sealed class Request { public string root; public int concurrency; public bool profiling; public string mode; public string[] excludedRoots; public string[] storageRoots; }
  public sealed class Reply { public bool ok, directory, file, abort; public string[] allow; }
  sealed class Frame { public long id, parent; public string path, name; public ulong ino, inoHigh; }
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
  const uint FILE_LIST_DIRECTORY = 0x00000001u, FILE_READ_ATTRIBUTES = 0x00000080u, SHARE_ALL = 0x00000007u, OPEN_EXISTING = 3u, BACKUP_SEMANTICS = 0x02000000u;
  const uint OPEN_REPARSE_POINT = 0x00200000u, OPEN_NO_RECALL = 0x00100000u;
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
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool GetVolumeInformationW(string root, StringBuilder volume, int volumeLength,
    out uint serial, out uint maxComponent, out uint flags, StringBuilder filesystem, int filesystemLength);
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
  static bool narrowFallbackSafe;
  static string mftFallbackReason;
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
  static int byNameAvailable = 1;
  static bool QueryHandle(string path, out StatInfo info) {
    info = default(StatInfo);
    uint driveType = GetDriveTypeW(path.Substring(0, 3));
    if (driveType != 2 && driveType != 3 && driveType != 5 && driveType != 6) return false;
    IntPtr handle = CreateFileW(Native(path), FILE_READ_ATTRIBUTES, SHARE_ALL, IntPtr.Zero, OPEN_EXISTING,
      BACKUP_SEMANTICS | OPEN_REPARSE_POINT | OPEN_NO_RECALL, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return false;
    try {
      BasicInfo basic; StandardInfo standard; IdentityInfo identity;
      if (!GetFileInformationByHandleEx(handle, BasicClass, out basic, (uint)Marshal.SizeOf(typeof(BasicInfo))) ||
          !GetFileInformationByHandleEx(handle, StandardClass, out standard, (uint)Marshal.SizeOf(typeof(StandardInfo))) ||
          !GetFileInformationByHandleEx(handle, IdentityClass, out identity, (uint)Marshal.SizeOf(typeof(IdentityInfo)))) return false;
      info = new StatInfo { id = unchecked((long)identity.idLow), creation = basic.creation, access = basic.access,
        write = basic.write, change = basic.change, allocation = standard.allocationSize, size = standard.size,
        attributes = basic.attributes, links = standard.links, deviceType = 7, volume = unchecked((long)identity.volume),
        idLow = identity.idLow, idHigh = identity.idHigh };
      return CompatibleTime(info.creation) && CompatibleTime(info.write) && CompatibleTime(info.change);
    } finally { CloseHandle(handle); }
  }
  static bool Query(string path, out StatInfo info) {
    long start = Tick(); if (profiling) Interlocked.Increment(ref queryCalls);
    try {
      if (Volatile.Read(ref byNameAvailable) != 0) {
        try {
          if (GetFileInformationByName(Native(path), 3, out info, (uint)Marshal.SizeOf(typeof(StatInfo))))
            return (info.deviceType == 7 || info.deviceType == 2) && CompatibleTime(info.creation) && CompatibleTime(info.write) && CompatibleTime(info.change);
          int error = Marshal.GetLastWin32Error();
          if (error == 50 || error == 87 || error == 120) Interlocked.Exchange(ref byNameAvailable, 0);
        } catch (DllNotFoundException) { Interlocked.Exchange(ref byNameAvailable, 0); }
          catch (EntryPointNotFoundException) { Interlocked.Exchange(ref byNameAvailable, 0); }
      }
      return QueryHandle(path, out info);
    } finally { Accumulate(ref queryTicks, start); }
  }
  static bool BulkAvailable(string path, StatInfo initial) {
    IntPtr handle = CreateFileW(Native(path), FILE_LIST_DIRECTORY, SHARE_ALL, IntPtr.Zero, OPEN_EXISTING,
      BACKUP_SEMANTICS | OPEN_REPARSE_POINT | OPEN_NO_RECALL, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return false;
    IntPtr buffer = IntPtr.Zero;
    try {
      BasicInfo basic; IdentityInfo identity;
      if (!GetFileInformationByHandleEx(handle, BasicClass, out basic, (uint)Marshal.SizeOf(typeof(BasicInfo))) ||
          !GetFileInformationByHandleEx(handle, IdentityClass, out identity, (uint)Marshal.SizeOf(typeof(IdentityInfo))) ||
          (basic.attributes & 0x541400) != 0 || (basic.attributes & 0x10) == 0 ||
          identity.idLow != (initial.idHigh != 0 ? initial.idLow : unchecked((ulong)initial.id)) || identity.idHigh != initial.idHigh ||
          (identity.volume & 0xffffffffUL) != ((ulong)initial.volume & 0xffffffffUL)) return false;
      buffer = Marshal.AllocHGlobal(BulkBufferBytes);
      bool available = GetFileInformationByHandleEx(handle, BulkClass, buffer, BulkBufferBytes);
      return available || Marshal.GetLastWin32Error() == ERROR_NO_MORE_FILES;
    } finally { if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer); CloseHandle(handle); }
  }
  // Keep exceptional timestamps on the existing runtime's path. Some Node builds
  // represent out-of-range seconds differently in bigint Stats and action guards.
  static bool CompatibleTime(long value) { return value >= 116444736000000000L && value <= 137919572470000000L; }
  static string Stat(StatInfo info) {
    // libuv reports the low 32 bits of the volume serial and an unsigned file ID.
    return "[" + Quote(((ulong)info.volume & 0xffffffffUL).ToString(culture)) + "," + Quote(unchecked((ulong)info.id).ToString(culture)) + "," + Quote(Number(info.size)) + "," + Quote(info.links.ToString(culture)) + "," + Quote(Number(info.creation)) + "," + Quote(Number(info.write)) + "," + Quote(Number(info.change)) + "]";
  }
  static void Entry(Frame frame, StatInfo info, bool fresh) {
    WriteEntry(frame, (uint)((ulong)info.volume & 0xffffffffUL), info.idHigh != 0 ? info.idLow : unchecked((ulong)info.id), info.idHigh, info.size, info.links, info.creation, info.write, info.change, info.attributes, fresh);
  }
  // A directory listing reports the same fields as one metadata query except the
  // link count, which is derived afterwards from how many names share an identity.
  static void EntryValues(Frame frame, ulong ino, ulong inoHigh, long size, uint links, long birth, long mtime, long ctime, uint attributes, bool fresh) {
    WriteEntry(frame, (uint)volumeSerial, ino, inoHigh, size, links, birth, mtime, ctime, attributes, fresh);
  }
  static void WriteName(string name) {
    if (name.Length < 1 || name.Length > UInt16.MaxValue) throw new InvalidDataException();
    recordWriter.Write((ushort)name.Length);
    // Encoding.Unicode replaces unpaired surrogates; write the original code units.
    foreach (char c in name) recordWriter.Write((ushort)c);
  }
  static void WriteEntry(Frame frame, uint dev, ulong ino, ulong inoHigh, long size, uint links, long birth, long mtime, long ctime, uint attributes, bool fresh) {
    // The name travels with the frame: splitting the path again would both cost a scan
    // per entry and throw on names Windows permits through \\?\ but Path rejects.
    string name = frame.parent == 0 ? frame.path : (frame.name ?? Path.GetFileName(frame.path));
    long start = Tick();
    lock (records) {
      Accumulate(ref recordLockTicks, start); start = Tick();
      if (recordCount > 0 && records.Length + 71 + name.Length * 2 + (inoHigh != 0 ? 8 : 0) > 1048576) Flush();
      recordWriter.Write((byte)((fresh ? 1 : 0) | (inoHigh != 0 ? 2 : 0))); recordWriter.Write((ulong)frame.id); recordWriter.Write((ulong)frame.parent); WriteName(name);
      recordWriter.Write(attributes); recordWriter.Write(dev); recordWriter.Write(ino); if (inoHigh != 0) recordWriter.Write(inoHigh); recordWriter.Write(size); recordWriter.Write(links);
      recordWriter.Write(birth); recordWriter.Write(mtime); recordWriter.Write(ctime);
      recordCount++; Accumulate(ref serializeTicks, start);
      if (recordCount >= 512 || records.Length >= 262144) Flush();
    }
  }
  static Reply Fallback(Frame frame, bool fresh) {
    long start = Tick(); if (profiling) Interlocked.Increment(ref fallbackCalls);
    try {
    if (frame.inoHigh != 0 || !narrowFallbackSafe) { Issue(frame.path, -2, !fresh); return new Reply(); }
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
      frame.ino = info.idHigh != 0 ? info.idLow : unchecked((ulong)info.id); frame.inoHigh = info.idHigh;
      Entry(frame, info, false);
      if ((info.attributes & 0x10) != 0) pending.Add(frame);
    });
  }
  // Read one directory through a single handle. Returns false only when nothing was
  // reported yet, so a failed attempt can always be retried by the per-name path.
  static bool Bulk(Frame frame, ConcurrentBag<Frame> pending) {
    string plain = frame.path.Length > 3 ? frame.path.TrimEnd('\\') : frame.path;
    IntPtr handle = CreateFileW(Native(plain), FILE_LIST_DIRECTORY, SHARE_ALL, IntPtr.Zero, OPEN_EXISTING,
      BACKUP_SEMANTICS | OPEN_REPARSE_POINT | OPEN_NO_RECALL, IntPtr.Zero);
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
      if ((frame.ino != 0 || frame.inoHigh != 0) && (identity.idLow != frame.ino || identity.idHigh != frame.inoHigh)) { Issue(frame.path, -1, false); return true; }
      // The folder record stores only its identity and times, so the standard
      // information (size and link count) is deliberately not read here: it was one
      // more call per folder for values the index never keeps.
      trusted.TryAdd(frame.path, 0);
      EntryValues(frame, identity.idLow, identity.idHigh, 0, 1, basic.creation, basic.write, basic.change, basic.attributes, true);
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
          ulong inoHigh = unchecked((ulong)Marshal.ReadInt64(at, 80));
          string name = Marshal.PtrToStringUni(new IntPtr(at.ToInt64() + 88), Marshal.ReadInt32(at, 60) / 2);
          if (name != "." && name != "..") {
            if (profiling) Interlocked.Increment(ref bulkEntries);
            var child = new Frame { id = Interlocked.Increment(ref nextId), parent = frame.id, path = prefix + name, name = name, ino = ino, inoHigh = inoHigh };
            if ((attributes & 0x400) != 0 && (reparseTag == 0xa0000003 || reparseTag == 0xa000000c)) Skipped(child.path);
            else if ((attributes & 0x541400) != 0) Issue(child.path, -1, true);
            else {
              long birth = Marshal.ReadInt64(at, 8), write = Marshal.ReadInt64(at, 24), change = Marshal.ReadInt64(at, 32), size = Marshal.ReadInt64(at, 40);
              if (CompatibleTime(birth) && CompatibleTime(write) && CompatibleTime(change)) {
                EntryValues(child, ino, inoHigh, size, 1, birth, write, change, attributes, false);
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
  // $MFT is one table holding every record on the volume, so a single sequential
  // pass replaces millions of directory handle calls. Only an elevated process can
  // open the raw volume; callers fall back to the directory walk when this fails.
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool ReadFile(IntPtr handle, byte[] buffer, uint length, out uint read, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetFilePointerEx(IntPtr handle, long distance, out long position, uint method);

  static int U16(byte[] buffer, int offset) { return buffer[offset] | (buffer[offset + 1] << 8); }
  static uint U32(byte[] buffer, int offset) { return (uint)(buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16) | (buffer[offset + 3] << 24)); }
  static long I64(byte[] buffer, int offset) { return BitConverter.ToInt64(buffer, offset); }
  static ulong U64(byte[] buffer, int offset) { return BitConverter.ToUInt64(buffer, offset); }

  struct MftName {
    public long parent;
    public ushort parentSeq;
    public string name;
  }

  sealed class MftNode {
    public ushort seq;
    public long birth, mtime, ctime, size;
    public uint stdAttrs, reparseTag;
    public bool directory, hasStdInfo, hasFnTimes, hasData, isReparse;
    public List<MftName> names;
  }

  sealed class MftExt {
    public long baseRef;
    public ushort baseSeq;
    public long birth, mtime, ctime, size;
    public uint stdAttrs, reparseTag;
    public bool hasStdInfo, hasData, isReparse;
    public List<MftName> names;
  }

  struct MftChild {
    public long record;
    public string name;
  }

  struct MftDir {
    public long record;
    public long id;
    public string prefix;
  }

  static bool ValidMftName(string text) {
    if (string.IsNullOrEmpty(text) || text == "." || text == "..") return false;
    for (int n = 0; n < text.Length; n++) {
      int code = (int)text[n];
      if (code < 32 || code == 92 || code == 47 || code == 58) return false;
    }
    return true;
  }

  static bool ApplyFixup(byte[] buffer, int off, int recordSize) {
    int usaOffset = U16(buffer, off + 4);
    int usaCount = U16(buffer, off + 6);
    if (usaOffset < 42 || usaCount < 2 || usaOffset + usaCount * 2 > recordSize) return false;
    int usn = U16(buffer, off + usaOffset);
    int sectors = usaCount - 1;
    if (sectors * 512 > recordSize) return false;
    for (int s = 1; s <= sectors; s++) {
      int sectorEnd = off + s * 512 - 2;
      if (U16(buffer, sectorEnd) != usn) return false;
      buffer[sectorEnd] = buffer[off + usaOffset + s * 2];
      buffer[sectorEnd + 1] = buffer[off + usaOffset + s * 2 + 1];
    }
    return true;
  }

  static bool ReadAt(IntPtr handle, long offset, byte[] buffer, int length) {
    if (offset < 0 || length <= 0 || length > buffer.Length) return false;
    if ((offset & 4095L) == 0 && (length & 4095) == 0) {
      long position;
      if (!SetFilePointerEx(handle, offset, out position, 0)) return false;
      uint read;
      return ReadFile(handle, buffer, (uint)length, out read, IntPtr.Zero) && read == (uint)length;
    }
    long alignedOffset = offset & ~4095L;
    int lead = (int)(offset - alignedOffset);
    int alignedLength = ((lead + length + 4095) / 4096) * 4096;
    var temp = new byte[alignedLength];
    long alignedPos;
    if (!SetFilePointerEx(handle, alignedOffset, out alignedPos, 0)) return false;
    uint alignedRead;
    if (!ReadFile(handle, temp, (uint)alignedLength, out alignedRead, IntPtr.Zero) || alignedRead < (uint)(lead + length)) return false;
    Buffer.BlockCopy(temp, lead, buffer, 0, length);
    return true;
  }

  static bool ReadRecordFromRuns(IntPtr volume, List<long[]> runs, int clusterSize, int recordSize, long recordNumber, byte[] buffer) {
    long targetByte = recordNumber * recordSize;
    long seenBytes = 0;
    for (int i = 0; i < runs.Count; i++) {
      long runBytes = runs[i][1] * clusterSize;
      if (targetByte < seenBytes + runBytes) {
        if (runs[i][0] < 0) return false;
        long diskOffset = runs[i][0] * clusterSize + (targetByte - seenBytes);
        return ReadAt(volume, diskOffset, buffer, recordSize);
      }
      seenBytes += runBytes;
    }
    return false;
  }

  static bool AppendDataRuns(byte[] record, int p, int length, List<long[]> runs) {
    int runOffset = U16(record, p + 32);
    if (runOffset < 40 || runOffset >= length) return false;
    int i = p + runOffset, end = p + length;
    long lcn = 0;
    int added = 0;
    while (i < end) {
      int header = record[i++];
      if (header == 0) break;
      int countSize = header & 0x0f, offsetSize = (header >> 4) & 0x0f;
      if (countSize == 0 || countSize > 8 || offsetSize > 8 || i + countSize + offsetSize > end) return false;
      long count = 0, delta = 0;
      for (int n = 0; n < countSize; n++) count += (long)record[i + n] << (8 * n);
      i += countSize;
      for (int n = 0; n < offsetSize; n++) delta += (long)record[i + n] << (8 * n);
      if (offsetSize > 0 && offsetSize < 8 && (record[i + offsetSize - 1] & 0x80) != 0) delta -= 1L << (8 * offsetSize);
      i += offsetSize;
      if (count <= 0) continue;
      if (offsetSize == 0) {
        runs.Add(new long[] { -1, count });
        added++;
        continue;
      }
      lcn += delta;
      if (lcn < 0) return false;
      runs.Add(new long[] { lcn, count });
      added++;
    }
    return added > 0;
  }

  static void ParseAttributeListEntries(byte[] data, int offset, int length, List<long[]> extRecords) {
    int cur = offset, end = offset + length;
    while (cur + 26 <= end) {
      uint attrType = U32(data, cur);
      int entryLen = U16(data, cur + 4);
      if (entryLen < 26 || cur + entryLen > end) break;
      byte nameLen = data[cur + 6];
      long startVcn = I64(data, cur + 8);
      long extRef = (long)(U64(data, cur + 16) & 0xFFFFFFFFFFFFUL);
      if (attrType == 0x80 && nameLen == 0 && extRef != 0) {
        extRecords.Add(new long[] { startVcn, extRef });
      }
      cur += entryLen;
    }
  }

  // $MFT's own data can be fragmented across record 0 and optional $ATTRIBUTE_LIST
  // extension records (resident or non-resident). If any extent cannot be resolved
  // cleanly, fail safely so the caller falls back to the verified directory walk.
  static List<long[]> MftRuns(IntPtr volume, byte[] record, int clusterSize, int recordSize) {
    var runs = new List<long[]>();
    var extRecords = new List<long[]>();
    int used = U16(record, 24);
    if (used < 48 || used > recordSize) return null;
    int p = U16(record, 20);
    while (p + 8 <= used) {
      uint type = U32(record, p);
      if (type == 0xffffffff) break;
      int length = (int)U32(record, p + 4);
      if (length < 8 || p + length > used) break;
      if (type == 0x80 && record[p + 8] == 1 && record[p + 9] == 0) {
        if (!AppendDataRuns(record, p, length, runs)) return null;
      } else if (type == 0x20) {
        if (record[p + 8] == 0) {
          int voff = U16(record, p + 20);
          int vlen = (int)U32(record, p + 16);
          if (voff < 24 || vlen < 0 || p + voff + vlen > p + length) return null;
          ParseAttributeListEntries(record, p + voff, vlen, extRecords);
        } else {
          if (length < 56) return null;
          long realSize = I64(record, p + 48);
          if (realSize <= 0 || realSize > 16L * 1024 * 1024) return null;
          var listRuns = new List<long[]>();
          if (!AppendDataRuns(record, p, length, listRuns)) return null;
          var listBuf = new byte[(int)realSize];
          int copied = 0;
          for (int lr = 0; lr < listRuns.Count && copied < listBuf.Length; lr++) {
            if (listRuns[lr][0] < 0) return null;
            long runBytes = listRuns[lr][1] * clusterSize;
            int take = (int)Math.Min(runBytes, listBuf.Length - copied);
            var seg = new byte[take];
            if (!ReadAt(volume, listRuns[lr][0] * clusterSize, seg, take)) return null;
            Buffer.BlockCopy(seg, 0, listBuf, copied, take);
            copied += take;
          }
          if (copied < listBuf.Length) return null;
          ParseAttributeListEntries(listBuf, 0, listBuf.Length, extRecords);
        }
      }
      p += length;
    }
    if (extRecords.Count > 0) {
      extRecords.Sort(delegate(long[] a, long[] b) { return a[0].CompareTo(b[0]); });
      var seen = new HashSet<long>();
      var extBuf = new byte[recordSize];
      for (int e = 0; e < extRecords.Count; e++) {
        long extRef = extRecords[e][1];
        if (!seen.Add(extRef)) continue;
        if (!ReadRecordFromRuns(volume, runs, clusterSize, recordSize, extRef, extBuf)) return null;
        if (extBuf[0] != (byte)'F' || extBuf[1] != (byte)'I' || extBuf[2] != (byte)'L' || extBuf[3] != (byte)'E') return null;
        if (!ApplyFixup(extBuf, 0, recordSize)) return null;
        int eUsed = U16(extBuf, 24);
        if (eUsed < 48 || eUsed > recordSize) return null;
        int ep = U16(extBuf, 20);
        while (ep + 8 <= eUsed) {
          uint eType = U32(extBuf, ep);
          if (eType == 0xffffffff) break;
          int eLen = (int)U32(extBuf, ep + 4);
          if (eLen < 8 || ep + eLen > eUsed) break;
          if (eType == 0x80 && extBuf[ep + 8] == 1 && extBuf[ep + 9] == 0) {
            if (!AppendDataRuns(extBuf, ep, eLen, runs)) return null;
          }
          ep += eLen;
        }
      }
    }
    return runs;
  }

  static bool MatchesPathRoot(string fullPath, string[] roots) {
    if (roots == null || roots.Length == 0) return false;
    for (int i = 0; i < roots.Length; i++) {
      string r = roots[i];
      if (string.IsNullOrEmpty(r)) continue;
      if (fullPath.Length == r.Length) {
        if (string.Equals(fullPath, r, StringComparison.OrdinalIgnoreCase)) return true;
      } else if (fullPath.Length > r.Length && fullPath[r.Length] == '\\') {
        if (fullPath.StartsWith(r, StringComparison.OrdinalIgnoreCase)) return true;
      }
    }
    return false;
  }

  static bool IsProtectedCloudName(string name) {
    if (string.IsNullOrEmpty(name)) return false;
    if (string.Equals(name, "OneDrive", StringComparison.OrdinalIgnoreCase) ||
        name.StartsWith("OneDrive - ", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(name, "Dropbox", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(name, "Google Drive", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(name, "GoogleDrive", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(name, "iCloud", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(name, "iCloud Drive", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(name, "iCloudDrive", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(name, "My Drive", StringComparison.OrdinalIgnoreCase) ||
        string.Equals(name, "我的云端硬盘", StringComparison.OrdinalIgnoreCase)) return true;
    return false;
  }

  static string[] NormalizeRoots(string[] raw) {
    if (raw == null || raw.Length == 0) return null;
    var list = new List<string>(raw.Length);
    for (int i = 0; i < raw.Length; i++) {
      string value = raw[i];
      if (string.IsNullOrEmpty(value)) continue;
      string trimmed = value.Length > 3 ? value.TrimEnd('\\', '/') : value;
      if (trimmed.Length > 0) list.Add(trimmed);
    }
    return list.Count > 0 ? list.ToArray() : null;
  }

  static bool MftScan(Request request) {
    mftFallbackReason = null;
    string root = request.root;
    // The table describes one whole volume; a subfolder scan must keep walking.
    if (root.Length != 3 || root[1] != ':' || root[2] != (char)92) { mftFallbackReason = "not-volume-root"; return false; }
    IntPtr volume = CreateFileW(@"\\.\" + root.Substring(0, 2), 0x80000000u, SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
    if (volume == new IntPtr(-1)) { mftFallbackReason = "open-volume:" + Marshal.GetLastWin32Error(); return false; }
    try {
      var boot = new byte[512];
      if (!ReadAt(volume, 0, boot, 512)) { mftFallbackReason = "read-boot:" + Marshal.GetLastWin32Error(); return false; }
      if (boot[3] != (byte)'N' || boot[4] != (byte)'T' || boot[5] != (byte)'F' || boot[6] != (byte)'S') { mftFallbackReason = "not-ntfs"; return false; }
      int clusterSize = U16(boot, 0x0b) * boot[0x0d];
      int recordClusters = (sbyte)boot[0x40];
      int recordSize = recordClusters > 0 ? recordClusters * clusterSize : 1 << -recordClusters;
      long mftLcn = I64(boot, 0x30);
      if (clusterSize <= 0 || clusterSize > 65536 || recordSize < 512 || recordSize > 8192 || mftLcn <= 0) { mftFallbackReason = "invalid-geometry"; return false; }

      var first = new byte[recordSize];
      if (!ReadAt(volume, mftLcn * clusterSize, first, recordSize)) { mftFallbackReason = "read-mft0:" + Marshal.GetLastWin32Error(); return false; }
      if (first[0] != (byte)'F' || first[1] != (byte)'I' || first[2] != (byte)'L' || first[3] != (byte)'E') { mftFallbackReason = "invalid-mft0"; return false; }
      if (!ApplyFixup(first, 0, recordSize)) { mftFallbackReason = "fixup-mft0"; return false; }
      List<long[]> runs = MftRuns(volume, first, clusterSize, recordSize);
      if (runs == null || runs.Count == 0) { mftFallbackReason = "mft-runs"; return false; }

      long totalRecords = 0;
      for (int i = 0; i < runs.Count; i++) totalRecords += runs[i][1] * clusterSize / recordSize;
      if (totalRecords <= 16 || totalRecords > 64L * 1024 * 1024) { mftFallbackReason = "record-count"; return false; }

      var nodes = new MftNode[totalRecords];
      var extensions = new List<MftExt>(16384);
      var chunk = new byte[8 * 1024 * 1024];
      long recordNumber = 0;
      for (int r = 0; r < runs.Count; r++) {
        if (runs[r][0] < 0) {
          recordNumber += runs[r][1] * clusterSize / recordSize;
          continue;
        }
        long start = runs[r][0] * clusterSize;
        long bytes = runs[r][1] * clusterSize;
        long consumed = 0;
        while (consumed < bytes && recordNumber < totalRecords) {
          int want = (int)Math.Min(chunk.Length, bytes - consumed);
          want -= want % recordSize;
          if (want == 0) break;
          if (!ReadAt(volume, start + consumed, chunk, want)) { mftFallbackReason = "read-chunk:" + Marshal.GetLastWin32Error(); return false; }
          for (int off = 0; off + recordSize <= want && recordNumber < totalRecords; off += recordSize, recordNumber++) {
            if (chunk[off] != (byte)'F' || chunk[off + 1] != (byte)'I' || chunk[off + 2] != (byte)'L' || chunk[off + 3] != (byte)'E') continue;
            if (!ApplyFixup(chunk, off, recordSize)) continue;
            int used = U16(chunk, off + 24);
            if (used < 48 || used > recordSize) continue;
            int flags = U16(chunk, off + 22);
            if ((flags & 1) == 0) continue;

            ushort seq = (ushort)U16(chunk, off + 16);
            ulong baseRaw = U64(chunk, off + 32);
            long baseRef = (long)(baseRaw & 0xFFFFFFFFFFFFUL);
            ushort baseSeq = (ushort)(baseRaw >> 48);
            bool isExt = baseRef != 0 && baseRef != recordNumber;

            long birth = 0, mtime = 0, ctime = 0, size = 0;
            long fnBirth = 0, fnMtime = 0, fnCtime = 0;
            uint stdAttrs = 0, reparseTag = 0;
            bool hasStdInfo = false, hasFnTimes = false, hasData = false, isReparse = false;
            List<MftName> names = null;

            int p = U16(chunk, off + 20);
            while (p + 8 <= used) {
              uint type = U32(chunk, off + p);
              if (type == 0xffffffff) break;
              int length = (int)U32(chunk, off + p + 4);
              if (length < 8 || p + length > used) break;
              if (type == 0x10 && chunk[off + p + 8] == 0) {
                int voff = U16(chunk, off + p + 20), d = off + p + voff;
                if (d + 36 <= off + p + length) {
                  birth = I64(chunk, d);
                  mtime = I64(chunk, d + 8);
                  ctime = I64(chunk, d + 16);
                  stdAttrs = U32(chunk, d + 32);
                  hasStdInfo = true;
                }
              } else if (type == 0xC0 && chunk[off + p + 9] == 0) {
                isReparse = true;
                if (chunk[off + p + 8] == 0) {
                  int voff = U16(chunk, off + p + 20), d = off + p + voff;
                  if (d + 4 <= off + p + length) reparseTag = U32(chunk, d);
                }
              } else if (type == 0x30 && chunk[off + p + 8] == 0 && chunk[off + p + 9] == 0) {
                int voff = U16(chunk, off + p + 20), d = off + p + voff;
                if (d + 66 <= off + p + length) {
                  ulong parentRaw = U64(chunk, d);
                  long parentRef = (long)(parentRaw & 0xFFFFFFFFFFFFUL);
                  ushort parentSeq = (ushort)(parentRaw >> 48);
                  if (!hasFnTimes) {
                    fnBirth = I64(chunk, d + 8);
                    fnMtime = I64(chunk, d + 16);
                    fnCtime = I64(chunk, d + 24);
                    hasFnTimes = true;
                  }
                  if ((U32(chunk, d + 56) & 0x400) != 0) isReparse = true;
                  int nameLength = chunk[d + 64];
                  byte ns = chunk[d + 65];
                  if (ns != 2 && nameLength > 0 && d + 66 + nameLength * 2 <= off + p + length) {
                    string text = Encoding.Unicode.GetString(chunk, d + 66, nameLength * 2);
                    if (ValidMftName(text)) {
                      if (names == null) names = new List<MftName>(1);
                      names.Add(new MftName { parent = parentRef, parentSeq = parentSeq, name = text });
                    }
                  }
                }
              } else if (type == 0x80 && chunk[off + p + 9] == 0) {
                // Only the first extent (lowestVcn == 0) holds the real file size.
                if (chunk[off + p + 8] == 1) {
                  if (length >= 56 && I64(chunk, off + p + 16) == 0) {
                    long real = I64(chunk, off + p + 48);
                    if (real >= 0) { size = real; hasData = true; }
                  }
                } else if (length >= 24) {
                  size = U32(chunk, off + p + 16);
                  hasData = true;
                }
              }
              p += length;
            }

            if (isExt) {
              if (hasStdInfo || hasData || isReparse || names != null) {
                extensions.Add(new MftExt {
                  baseRef = baseRef, baseSeq = baseSeq,
                  birth = birth, mtime = mtime, ctime = ctime, size = size,
                  stdAttrs = stdAttrs, reparseTag = reparseTag,
                  hasStdInfo = hasStdInfo, hasData = hasData, isReparse = isReparse,
                  names = names
                });
              }
            } else {
              nodes[recordNumber] = new MftNode {
                seq = seq,
                directory = (flags & 2) != 0,
                birth = hasStdInfo ? birth : fnBirth,
                mtime = hasStdInfo ? mtime : fnMtime,
                ctime = hasStdInfo ? ctime : fnCtime,
                size = size,
                stdAttrs = stdAttrs,
                reparseTag = reparseTag,
                hasStdInfo = hasStdInfo,
                hasFnTimes = hasFnTimes,
                hasData = hasData,
                isReparse = isReparse,
                names = names
              };
            }
          }
          consumed += want;
        }
      }

      // Merge attributes and hardlink names from extension records into their base records.
      for (int i = 0; i < extensions.Count; i++) {
        MftExt ext = extensions[i];
        if (ext.baseRef < 0 || ext.baseRef >= totalRecords) continue;
        MftNode node = nodes[ext.baseRef];
        if (node == null || (ext.baseSeq != 0 && node.seq != ext.baseSeq)) continue;
        if (ext.hasStdInfo && !node.hasStdInfo) {
          node.birth = ext.birth; node.mtime = ext.mtime; node.ctime = ext.ctime;
          node.stdAttrs = ext.stdAttrs; node.hasStdInfo = true;
        }
        if (ext.isReparse) {
          node.isReparse = true;
          if (ext.reparseTag != 0) node.reparseTag = ext.reparseTag;
        }
        if (ext.hasData && !node.hasData) {
          node.size = ext.size; node.hasData = true;
        }
        if (ext.names != null) {
          if (node.names == null) node.names = ext.names;
          else node.names.AddRange(ext.names);
        }
      }
      extensions.Clear();

      // Build parent -> child name edges. Records 0..15 are NTFS system metafiles.
      var children = new Dictionary<long, List<MftChild>>(1 << 16);
      for (long r = 16; r < totalRecords; r++) {
        MftNode node = nodes[r];
        if (node == null || node.names == null || node.names.Count == 0) continue;
        int nameCount = node.names.Count;
        for (int n = 0; n < nameCount; n++) {
          MftName fn = node.names[n];
          if (fn.parent < 5 || fn.parent >= totalRecords || fn.parent == r) continue;
          MftNode parentNode = nodes[fn.parent];
          if (parentNode == null || !parentNode.directory) continue;
          if (fn.parentSeq != 0 && parentNode.seq != fn.parentSeq) continue;
          // Deduplicate identical (parent, name) pairs if base and extension both carried one.
          if (nameCount > 1) {
            bool duplicate = false;
            for (int prev = 0; prev < n; prev++) {
              if (node.names[prev].parent == fn.parent && string.Equals(node.names[prev].name, fn.name, StringComparison.OrdinalIgnoreCase)) { duplicate = true; break; }
            }
            if (duplicate) continue;
          }
          List<MftChild> siblings;
          if (!children.TryGetValue(fn.parent, out siblings)) { siblings = new List<MftChild>(4); children[fn.parent] = siblings; }
          siblings.Add(new MftChild { record = r, name = fn.name });
        }
        node.names = null;
      }

      uint serial, maxComponent, fsFlags;
      if (!GetVolumeInformationW(root.Substring(0, 3), null, 0, out serial, out maxComponent, out fsFlags, null, 0)) {
        mftFallbackReason = "volume-info:" + Marshal.GetLastWin32Error();
        return false;
      }

      const long rootRecord = 5;
      MftNode rootNode = nodes[rootRecord];
      if (rootNode == null || !rootNode.directory) { mftFallbackReason = "no-root-node"; return false; }
      ulong rootIno = ((ulong)rootNode.seq << 48) | (ulong)rootRecord;
      WriteFrame("{\"type\":\"ready\",\"narrowFallbackSafe\":true,\"attributes\":16,\"stat\":[" + Quote(serial.ToString(culture)) + "," + Quote(rootIno.ToString(culture)) + "," + Quote(Number(0)) + "," + Quote(Number(1)) + "," + Quote(Number(rootNode.birth)) + "," + Quote(Number(rootNode.mtime)) + "," + Quote(Number(rootNode.ctime)) + "]}");
      if (!ReadReply().ok) return true;

      string[] excluded = NormalizeRoots(request.excludedRoots);
      string[] storage = NormalizeRoots(request.storageRoots);
      var pending = new Queue<MftDir>();
      pending.Enqueue(new MftDir { record = rootRecord, id = 1, prefix = root });
      var visitedDirs = new HashSet<long>();
      visitedDirs.Add(rootRecord);
      long assigned = 1, emitted = 0;
      while (pending.Count != 0) {
        MftDir current = pending.Dequeue();
        List<MftChild> siblings;
        if (!children.TryGetValue(current.record, out siblings)) continue;
        for (int i = 0; i < siblings.Count; i++) {
          MftChild child = siblings[i];
          MftNode node = nodes[child.record];
          if (node == null || child.record == rootRecord) continue;
          string childPath = current.prefix + child.name;
          if (MatchesPathRoot(childPath, excluded)) continue;
          if (MatchesPathRoot(childPath, storage) || (node.directory && IsProtectedCloudName(child.name))) {
            Issue(childPath, -1, true);
            continue;
          }
          uint attrs = node.hasStdInfo ? node.stdAttrs : (node.directory ? 16u : 128u);
          // In raw NTFS $STANDARD_INFORMATION, bit 0x40000 is FILE_ATTRIBUTE_EA (set by
          // Windows Code Integrity / Defender on binaries), not Win32's virtual
          // FILE_ATTRIBUTE_RECALL_ON_OPEN (cloud files still carry a cloud reparse point
          // or OFFLINE/UNPINNED/RECALL_ON_DATA_ACCESS bits). WOF single-file compression
          // (0x80000017) is transparently local under wof.sys and not a link/cloud placeholder.
          attrs &= ~0x00040000u;
          bool isWofFile = !node.directory && node.isReparse && node.reparseTag == 0x80000017u;
          if (node.isReparse && !isWofFile) attrs |= 0x400u;
          else if (isWofFile) attrs &= ~0x400u;
          if ((attrs & 0x400u) != 0 && (node.reparseTag == 0xa0000003u || node.reparseTag == 0xa000000cu)) {
            Skipped(childPath);
            continue;
          }
          if ((attrs & 0x541400u) != 0) {
            Issue(childPath, -1, true);
            continue;
          }
          if (node.directory && !visitedDirs.Add(child.record)) continue;
          long id = ++assigned;
          if (!CompatibleTime(node.birth) || !CompatibleTime(node.mtime) || !CompatibleTime(node.ctime)) {
            var frame = new Frame { id = id, parent = current.id, path = childPath, name = child.name };
            var reply = Fallback(frame, node.directory);
            if (reply.ok && reply.directory) pending.Enqueue(new MftDir { record = child.record, id = id, prefix = childPath + "\\" });
            continue;
          }
          ulong ino = ((ulong)node.seq << 48) | (ulong)child.record;
          uint cleanAttrs = node.directory ? ((attrs & ~0x541400u) | 0x10u) : ((attrs & ~0x541410u) == 0 ? 128u : (attrs & ~0x541410u));
          WriteEntry(new Frame { id = id, parent = current.id, name = child.name }, serial, ino, 0UL,
            node.directory ? 0L : Math.Max(0L, node.size), 1u, node.birth, node.mtime, node.ctime, cleanAttrs, node.directory);
          emitted++;
          if (node.directory) pending.Enqueue(new MftDir { record = child.record, id = id, prefix = childPath + "\\" });
          if (emitted % 8192 == 0) {
            Flush();
            int percent = (int)Math.Min(99, emitted * 100 / Math.Max(1, totalRecords));
            WriteFrame("{\"type\":\"progress\",\"pendingDirectories\":" + Number(pending.Count) + ",\"percent\":" + Number(percent) + "}");
          }
        }
      }
      Flush();
      WriteFrame(profiling ? "{\"type\":\"done\",\"mode\":\"mft\",\"profile\":" + Profile() + "}" : "{\"type\":\"done\",\"mode\":\"mft\"}");
      return true;
    } finally { CloseHandle(volume); }
  }

  public static void Serve() {
    try {
      Request request;
      using (var input = new MemoryStream(Encoding.UTF8.GetBytes(Console.ReadLine()))) request = (Request)new DataContractJsonSerializer(typeof(Request)).ReadObject(input);
      profiling = request.profiling;
      if (request.root == null || request.root.Length < 3 || !Char.IsLetter(request.root[0]) || request.root.Substring(1,2) != ":\\" || request.root.IndexOf('\0') >= 0 || request.concurrency < 1 || request.concurrency > 8) throw new ArgumentException();
      uint volumeNumber, maxComponent, fsFlags; var filesystem = new StringBuilder(64);
      bool knownFilesystem = GetVolumeInformationW(request.root.Substring(0, 3), null, 0, out volumeNumber, out maxComponent, out fsFlags, filesystem, filesystem.Capacity);
      string fsName = filesystem.ToString();
      narrowFallbackSafe = knownFilesystem && (fsName.Equals("NTFS", StringComparison.OrdinalIgnoreCase) || fsName.Equals("FAT", StringComparison.OrdinalIgnoreCase) || fsName.Equals("FAT32", StringComparison.OrdinalIgnoreCase) || fsName.Equals("exFAT", StringComparison.OrdinalIgnoreCase));
      int error;
      StatInfo initial;
      // The $MFT pass needs an elevated volume handle; when that is unavailable the
      // directory walk below runs unchanged.
      if (request.mode == "mft" && MftScan(request)) return;
      if (!Ancestors(request.root, out error) || !Query(request.root, out initial) || (initial.attributes & 0x10) == 0 ||
          (Volatile.Read(ref byNameAvailable) == 0 && !BulkAvailable(request.root, initial))) { WriteFrame(narrowFallbackSafe ? "{\"type\":\"unsupported\"}" : "{\"type\":\"error\"}"); return; }
      WriteFrame("{\"type\":\"ready\",\"narrowFallbackSafe\":" + (narrowFallbackSafe ? "true" : "false") + ",\"attributes\":" + initial.attributes.ToString(culture) + ",\"stat\":" + Stat(initial) + "}");
      if (!ReadReply().ok) return;
      volumeSerial = (ulong)initial.volume & 0xffffffffUL;
      elapsed.Start();
      var pending = new List<Frame> { new Frame { id = 1, parent = 0, path = request.root, ino = initial.idHigh != 0 ? initial.idLow : unchecked((ulong)initial.id), inoHigh = initial.idHigh } };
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
      string fallbackField = !string.IsNullOrEmpty(mftFallbackReason) ? ",\"mftFallback\":" + Quote(mftFallbackReason) : "";
      Flush(); WriteFrame(profiling ? "{\"type\":\"done\",\"mode\":\"walk\"" + fallbackField + ",\"profile\":" + Profile() + "}" : "{\"type\":\"done\",\"mode\":\"walk\"" + fallbackField + "}");
    } catch (DllNotFoundException) { WriteFrame(narrowFallbackSafe ? "{\"type\":\"unsupported\"}" : "{\"type\":\"error\"}"); }
    catch (EntryPointNotFoundException) { WriteFrame(narrowFallbackSafe ? "{\"type\":\"unsupported\"}" : "{\"type\":\"error\"}"); }
    catch (OperationCanceledException) { }
    catch (Exception failure) {
      try {
        if (Environment.GetEnvironmentVariable("TV_MFT_DEBUG") == "1") File.AppendAllText(Path.Combine(Path.GetTempPath(), "tv-mft-err.txt"), failure.ToString() + (char)10);
      } catch { }
      try { WriteFrame("{\"type\":\"error\"}"); } catch { }
    }
  }
}
