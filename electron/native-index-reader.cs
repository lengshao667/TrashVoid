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
  public sealed class Request { public string root; public int concurrency; public bool profiling; public string mode; }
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

  sealed class MftNode {
    public long parent;
    public string name;
    public long birth, mtime, ctime, size;
    public bool directory, reparse;
  }

  static string CleanName(string text) {
    // Names are documented not to contain separators; a stray one means the record's
    // name field is padded, so keep the valid prefix instead of aborting the scan.
    for (int n = 0; n < text.Length; n++) {
      int code = (int)text[n];
      if (code < 32 || code == 92 || code == 47 || code == 58 || code == 42 || code == 63 || code == 34 || code == 60 || code == 62 || code == 124) {
        return n == 0 ? null : text.Substring(0, n);
      }
    }
    return text;
  }

  static bool ReadAt(IntPtr handle, long offset, byte[] buffer, int length) {
    long position;
    if (!SetFilePointerEx(handle, offset, out position, 0)) return false;
    uint read;
    return ReadFile(handle, buffer, (uint)length, out read, IntPtr.Zero) && read == (uint)length;
  }

  // $MFT's own data is fragmented, so its records are only reachable by following
  // the data runs stored in record 0 rather than reading from one offset.
  static List<long[]> MftRuns(byte[] record, int recordSize) {
    var runs = new List<long[]>();
    int p = U16(record, 20);
    while (p + 8 < recordSize) {
      uint type = U32(record, p);
      if (type == 0xffffffff) break;
      int length = (int)U32(record, p + 4);
      if (length < 8 || p + length > recordSize) break;
      if (type == 0x80 && record[p + 8] == 1) {
        int runOffset = U16(record, p + 32);
        int i = p + runOffset, end = p + length;
        long lcn = 0;
        while (i < end) {
          int header = record[i++];
          if (header == 0) break;
          int countSize = header & 0x0f, offsetSize = (header >> 4) & 0x0f;
          long count = 0, delta = 0;
          for (int n = 0; n < countSize; n++) count += (long)record[i + n] << (8 * n);
          i += countSize;
          for (int n = 0; n < offsetSize; n++) delta += (long)record[i + n] << (8 * n);
          if (offsetSize > 0 && offsetSize < 8 && (record[i + offsetSize - 1] & 0x80) != 0) delta -= 1L << (8 * offsetSize);
          i += offsetSize;
          if (offsetSize == 0) continue;
          lcn += delta;
          runs.Add(new long[] { lcn, count });
        }
        return runs;
      }
      p += length;
    }
    return runs;
  }

  static bool MftScan(string root) {
    // The table describes one whole volume; a subfolder scan must keep walking.
    if (root.Length != 3 || root[1] != ':' || root[2] != (char)92) return false;
    IntPtr volume = CreateFileW(@"\\.\" + root.Substring(0, 2), 0x80000000u, SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
    if (volume == new IntPtr(-1)) return false;
    try {
      var boot = new byte[512];
      if (!ReadAt(volume, 0, boot, 512)) return false;
      int clusterSize = U16(boot, 0x0b) * boot[0x0d];
      int recordClusters = (sbyte)boot[0x40];
      int recordSize = recordClusters > 0 ? recordClusters * clusterSize : 1 << -recordClusters;
      long mftLcn = I64(boot, 0x30);
      if (clusterSize <= 0 || clusterSize > 65536 || recordSize < 512 || recordSize > 8192 || mftLcn <= 0) return false;

      var first = new byte[recordSize];
      if (!ReadAt(volume, mftLcn * clusterSize, first, recordSize)) return false;
      if (first[0] != (byte)'F' || first[1] != (byte)'I' || first[2] != (byte)'L' || first[3] != (byte)'E') return false;
      List<long[]> runs = MftRuns(first, recordSize);
      if (runs.Count == 0) return false;

      long totalRecords = 0;
      for (int i = 0; i < runs.Count; i++) totalRecords += runs[i][1] * clusterSize / recordSize;
      if (totalRecords <= 0 || totalRecords > 64L * 1024 * 1024) return false;

      var nodes = new List<MftNode>();
      var children = new Dictionary<long, List<long>>(1 << 16);
      var chunk = new byte[8 * 1024 * 1024];
      for (int r = 0; r < runs.Count; r++) {
        long start = runs[r][0] * clusterSize;
        long bytes = runs[r][1] * clusterSize;
        long consumed = 0;
        while (consumed < bytes) {
          int want = (int)Math.Min(chunk.Length, bytes - consumed);
          want -= want % recordSize;
          if (want == 0) break;
          if (!ReadAt(volume, start + consumed, chunk, want)) break;
          for (int off = 0; off + recordSize <= want; off += recordSize) {
            long recordNumber = nodes.Count;
            nodes.Add(null);
            if (chunk[off] != (byte)'F' || chunk[off + 1] != (byte)'I' || chunk[off + 2] != (byte)'L' || chunk[off + 3] != (byte)'E') continue;
            int used = U16(chunk, off + 24);
            if (used < 48 || used > recordSize) continue;
            int flags = U16(chunk, off + 22);
            if ((flags & 1) == 0) continue;
            if (U64(chunk, off + 32) % (1UL << 48) != 0) continue;
            var node = new MftNode();
            node.directory = (flags & 2) != 0;
            long baseRef = (long)(U64(chunk, off + 32) % (1UL << 48));
            long owner = baseRef != 0 && baseRef != recordNumber ? baseRef : recordNumber;
            uint residentSize = 0;
            bool hasData = false;
            int p = U16(chunk, off + 20);
            while (p + 8 <= used) {
              uint type = U32(chunk, off + p);
              if (type == 0xffffffff) break;
              int length = (int)U32(chunk, off + p + 4);
              if (length < 8 || p + length > used) break;
              if (type == 0x10 && chunk[off + p + 8] == 0) {
                int voff = U16(chunk, off + p + 20), d = off + p + voff;
                if (d + 32 <= off + p + length) { node.birth = I64(chunk, d); node.mtime = I64(chunk, d + 8); node.ctime = I64(chunk, d + 16); }
              } else if (type == 0x30 && chunk[off + p + 8] == 0 && chunk[off + p + 9] == 0) {
                int voff = U16(chunk, off + p + 20), d = off + p + voff;
                if (d + 66 <= off + p + length) {
                  node.parent = (long)(U64(chunk, d) % (1UL << 48));
                  node.birth = I64(chunk, d + 8); node.mtime = I64(chunk, d + 16); node.ctime = I64(chunk, d + 24);
                  node.size = I64(chunk, d + 48);
                  node.reparse = (U32(chunk, d + 56) & 0x400) != 0;
                  int nameLength = chunk[d + 64];
                  if (chunk[d + 65] != 2 && nameLength > 0 && d + 66 + nameLength * 2 <= off + p + length) {
                    string text = CleanName(Encoding.Unicode.GetString(chunk, d + 66, nameLength * 2));
                    if (text != null && node.name == null) node.name = text;
                  }
                }
              } else if (type == 0x80 && chunk[off + p + 9] == 0) {
                // The authoritative size is in $DATA; $FILE_NAME sizes go stale.
                hasData = true;
                if (chunk[off + p + 8] == 1) { long real = I64(chunk, off + p + 48); if (real >= 0) node.size = real; }
                else residentSize = U32(chunk, off + p + 16);
              }
              p += length;
            }
            if (hasData && !node.directory && residentSize != 0) node.size = residentSize;
            if (node.name != null) {
              // Names are documented not to contain separators; a stray one means the
              // record's name field is padded, so keep the valid prefix instead of aborting.
              int cut = -1;
              for (int n = 0; n < node.name.Length; n++) {
                int code = (int)node.name[n];
                if (code < 32 || code == 92 || code == 47 || code == 58 || code == 42 || code == 63 || code == 34 || code == 60 || code == 62 || code == 124) { cut = n; break; }
              }
              if (cut == 0) node.name = null;
              else if (cut > 0) node.name = node.name.Substring(0, cut);
            }
            if (node.name == null || node.parent <= 0 || node.reparse) continue;
            while (nodes.Count <= owner) nodes.Add(null);
            if (nodes[(int)owner] != null) continue;
            nodes[(int)owner] = node;
            List<long> siblings;
            if (!children.TryGetValue(node.parent, out siblings)) { siblings = new List<long>(4); children[node.parent] = siblings; }
            siblings.Add(owner);
          }
          consumed += want;
        }
      }

      uint serial, maxComponent, fsFlags;
      var label = new StringBuilder(64);
      GetVolumeInformationW(root.Substring(0, 3), label, 64, out serial, out maxComponent, out fsFlags, label, 0);

      const long rootRecord = 5;
      if (rootRecord >= nodes.Count || nodes[(int)rootRecord] == null) return false;
      MftNode rootNode = nodes[(int)rootRecord];
      WriteFrame("{\"type\":\"ready\",\"narrowFallbackSafe\":true,\"attributes\":16,\"stat\":[" + Quote(Number(serial)) + "," + Quote(Number(rootRecord + 2)) + "," + Quote(Number(0)) + "," + Quote(Number(1)) + "," + Quote(Number(rootNode.birth)) + "," + Quote(Number(rootNode.mtime)) + "," + Quote(Number(rootNode.ctime)) + "]}");
      if (!ReadReply().ok) return true;

      var pending = new Queue<long>();
      pending.Enqueue(rootRecord);
      var ids = new Dictionary<long, long>(nodes.Count);
      ids[rootRecord] = 1;
      long assigned = 1, emitted = 0;
      while (pending.Count != 0) {
        long current = pending.Dequeue();
        long parentId = ids[current];
        List<long> siblings;
        if (!children.TryGetValue(current, out siblings)) continue;
        for (int i = 0; i < siblings.Count; i++) {
          long record = siblings[i];
          MftNode node = nodes[(int)record];
          if (node == null || record == current || record == rootRecord) continue;
          if (ids.ContainsKey(record)) continue;
          long id = ++assigned;
          ids[record] = id;
          WriteEntry(new Frame { id = id, parent = parentId, name = node.name }, serial, (ulong)record,
            node.directory ? 0UL : (ulong)id, Math.Max(0, node.size), 1, node.birth, node.mtime, node.ctime,
            // 'fresh' marks the first listing of a directory; files must not carry it or
            // the scanner treats them as duplicate hardlink names and skips them.
            node.directory ? 16u : 128u, node.directory);
          emitted++;
          if (node.directory) pending.Enqueue(record);
          if (emitted % 8192 == 0) {
            Flush();
            int percent = (int)Math.Min(99, emitted * 100 / Math.Max(1, totalRecords));
            WriteFrame("{\"type\":\"progress\",\"pendingDirectories\":" + Number(pending.Count) + ",\"percent\":" + Number(percent) + "}");
          }
        }
      }
      Flush();
      WriteFrame("{\"type\":\"done\"}");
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
      if (request.mode == "mft" && MftScan(request.root)) return;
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
      Flush(); WriteFrame(profiling ? "{\"type\":\"done\",\"profile\":" + Profile() + "}" : "{\"type\":\"done\"}");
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
