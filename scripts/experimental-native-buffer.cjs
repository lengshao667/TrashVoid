// Benchmark-only transformation; the production helper remains unchanged.
module.exports = function localRecords(source, merge = false) {
  function replace(before, after) {
    if (!source.includes(before)) throw Error('Native helper changed; experiment needs review')
    source = source.replace(before, after)
  }
  const localFlush = merge ? `    long start = Tick();
    lock (records) {
      Accumulate(ref recordLockTicks, start);
      if (recordCount > 0 && (recordCount + local.count > 512 || records.Length + local.bytes.Length > 1048576)) FlushGlobal();
      records.Write(local.bytes.GetBuffer(), 0, (int)local.bytes.Length); recordCount += local.count;
      if (recordCount >= 512 || records.Length >= 262144) FlushGlobal();
    }` : '    WritePacket(2, (ushort)local.count, local.bytes.GetBuffer(), (int)local.bytes.Length);'
  replace('  static int recordCount;', `  static int recordCount;
  sealed class LocalRecords {
    public MemoryStream bytes = new MemoryStream(262144);
    public BinaryWriter writer;
    public int count;
    public LocalRecords() { writer = new BinaryWriter(bytes); }
  }
  [ThreadStatic] static LocalRecords localRecords;
  static void FlushLocal() {
    var local = localRecords;
    if (local == null || local.count == 0) return;
${localFlush}
    local.bytes.SetLength(0); local.bytes.Position = 0; local.count = 0;
  }`)
  if (merge) {
    replace('  static void Flush() {\n    lock (records) {', '  static void FlushGlobal() {\n    lock (records) {')
    replace('  static void Add(string value) {', '  static void Flush() { FlushLocal(); FlushGlobal(); }\n  static void Add(string value) {')
  } else replace('  static void Flush() {\n    lock (records) {', '  static void Flush() {\n    FlushLocal();\n    lock (records) {')
  replace('  static void WriteName(string name) {\n    if (name.Length < 1 || name.Length > UInt16.MaxValue) throw new InvalidDataException();\n    recordWriter.Write((ushort)name.Length);\n    // Encoding.Unicode replaces unpaired surrogates; write the original code units.\n    foreach (char c in name) recordWriter.Write((ushort)c);\n  }', `  static void WriteName(BinaryWriter writer, string name) {
    if (name.Length < 1 || name.Length > UInt16.MaxValue) throw new InvalidDataException();
    writer.Write((ushort)name.Length);
    foreach (char c in name) writer.Write((ushort)c);
  }`)
  replace('WriteName(name);', 'WriteName(recordWriter, name);')
  replace('    long start = Tick();\n    lock (records) {\n      Accumulate(ref recordLockTicks, start); start = Tick();\n      if (recordCount > 0', `    long start = Tick();
    if (localRecords != null) {
      var local = localRecords;
      if (local.count > 0 && local.bytes.Length + 71 + name.Length * 2 > 1048576) FlushLocal();
      local.writer.Write((byte)(fresh ? 1 : 0)); local.writer.Write((ulong)frame.id); local.writer.Write((ulong)frame.parent); WriteName(local.writer, name);
      local.writer.Write(attributes); local.writer.Write(dev); local.writer.Write(ino); local.writer.Write(size); local.writer.Write(links);
      local.writer.Write(birth); local.writer.Write(mtime); local.writer.Write(ctime);
      local.count++; Accumulate(ref serializeTicks, start);
      if (local.count >= 512 || local.bytes.Length >= 262144) FlushLocal();
      return;
    }
    lock (records) {
      Accumulate(ref recordLockTicks, start); start = Tick();
      if (recordCount > 0`)
  replace(`        Parallel.For(0, count, new ParallelOptions { MaxDegreeOfParallelism = directoryConcurrency }, i => {
          if (reply.allow[i] == "") Enumerate(batch[i], discovered, childConcurrency);
          else if (reply.allow[i] != "EXCLUDED") Issue(batch[i].path, -1, false);
        });`, `        Parallel.For<LocalRecords>(0, count, new ParallelOptions { MaxDegreeOfParallelism = directoryConcurrency },
          () => new LocalRecords(),
          (i, loop, local) => {
            localRecords = local;
            if (reply.allow[i] == "") Enumerate(batch[i], discovered, childConcurrency);
            else if (reply.allow[i] != "EXCLUDED") Issue(batch[i].path, -1, false);
            return local;
          },
          local => { localRecords = local; try { FlushLocal(); } finally { localRecords = null; local.writer.Dispose(); } });`)
  return source
}
