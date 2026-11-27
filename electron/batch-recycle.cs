using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class TrashVoidBatchRecycle {
    [StructLayout(LayoutKind.Sequential)] struct FileInfo {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [StructLayout(LayoutKind.Sequential)] struct BasicInfo {
        public long Creation, Access, Write, Change;
        public uint Attributes;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int type, out BasicInfo info, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder result, uint size, uint flags);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IShellItem item);

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
        void GetAttributes(uint mask, out uint attributes);
        void Compare(IShellItem other, uint hint, out int order);
    }

    [ComImport, Guid("947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileOperation {
        void Advise(ISink sink, out uint cookie);
        void Unadvise(uint cookie);
        void SetOperationFlags(uint flags);
        void SetProgressMessage(IntPtr message);
        void SetProgressDialog(IntPtr dialog);
        void SetProperties(IntPtr changes);
        void SetOwnerWindow(IntPtr owner);
        void ApplyPropertiesToItem(IntPtr item);
        void ApplyPropertiesToItems(IntPtr items);
        void RenameItem(IntPtr item, IntPtr name, IntPtr sink);
        void RenameItems(IntPtr items, IntPtr name);
        void MoveItem(IntPtr item, IntPtr folder, IntPtr name, IntPtr sink);
        void MoveItems(IntPtr items, IntPtr folder);
        void CopyItem(IntPtr item, IntPtr folder, IntPtr name, IntPtr sink);
        void CopyItems(IntPtr items, IntPtr folder);
        void DeleteItem(IShellItem item, ISink sink);
        void DeleteItems(IntPtr items);
        void NewItem(IntPtr folder, uint attrs, IntPtr name, IntPtr template, IntPtr sink);
        void PerformOperations();
        void GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
    }

    [ComVisible(true), Guid("04B0F1A7-9490-44BC-96E1-4296A31252E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface ISink {
        [PreserveSig] int StartOperations();
        [PreserveSig] int FinishOperations(int result);
        [PreserveSig] int PreRenameItem(uint flags, IntPtr item, IntPtr name);
        [PreserveSig] int PostRenameItem(uint flags, IntPtr item, IntPtr name, int result, IntPtr created);
        [PreserveSig] int PreMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
        [PreserveSig] int PostMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr created);
        [PreserveSig] int PreCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
        [PreserveSig] int PostCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr created);
        [PreserveSig] int PreDeleteItem(uint flags, IntPtr item);
        [PreserveSig] int PostDeleteItem(uint flags, IntPtr item, int result, IntPtr created);
        [PreserveSig] int PreNewItem(uint flags, IntPtr folder, IntPtr name);
        [PreserveSig] int PostNewItem(uint flags, IntPtr folder, IntPtr name, IntPtr template, uint attrs, int result, IntPtr created);
        [PreserveSig] int UpdateProgress(uint total, uint done);
        [PreserveSig] int ResetTimer();
        [PreserveSig] int PauseTimer();
        [PreserveSig] int ResumeTimer();
    }

    const int Refused = unchecked((int)0x80070005);
    const uint RecycleIfPossible = 0x80, FileSystemPath = 0x80058000;
    const uint FileReadAttributes = 0x80, DeleteAccess = 0x10000, ShareAll = 7, OpenExisting = 3,
        OpenReparsePoint = 0x00200000, BackupSemantics = 0x02000000;
    const uint DirectoryOrReparse = 0x410;
    const uint AllowUndo = 0x40, Silent = 4, NoErrorUI = 0x400, NoConnectedElements = 0x2000;
    const uint WantNukeWarning = 0x4000, RecycleOnDelete = 0x00080000;
    const long UnixFileTimeOffset = 116444736000000000L;
    static bool IsPermissionError(int error) {
        if (error < 0 && ((uint)error & 0xffff0000u) != 0x80070000u) return false;
        int code = error & 0xffff;
        return code == 5 || code == 740 || code == 1314;
    }

    public static bool CanOpenForDelete(string path, bool directory) {
        using (var handle = CreateFile(path, DeleteAccess, ShareAll, IntPtr.Zero, OpenExisting,
            OpenReparsePoint | (directory ? BackupSemantics : 0u), IntPtr.Zero)) {
            return !handle.IsInvalid;
        }
    }

    public sealed class Candidate {
        public string Path, Device, Index, ModifiedNs, ChangedNs;
        public long Size;
        public bool Directory;
        public Candidate[] Members;
        internal bool Current(out bool permissionDenied, bool wholeTree = false) {
            permissionDenied = false;
            if (Members != null) {
                foreach (var member in Members)
                    if (!member.Current(out permissionDenied, true)) return false;
                wholeTree = true;
            }
            ulong expectedIndex; uint expectedDevice; long modifiedNs, changedNs;
            if (!ulong.TryParse(Index, out expectedIndex) || !uint.TryParse(Device, out expectedDevice) ||
                !long.TryParse(ModifiedNs, out modifiedNs) || !long.TryParse(ChangedNs, out changedNs)) return false;
            using (var handle = CreateFile(Path, FileReadAttributes | DeleteAccess, ShareAll, IntPtr.Zero, OpenExisting,
                OpenReparsePoint | (Directory ? BackupSemantics : 0u), IntPtr.Zero)) {
                FileInfo info; BasicInfo basic;
                if (handle.IsInvalid) { permissionDenied = IsPermissionError(Marshal.GetLastWin32Error()); return false; }
                if (!GetFileInformationByHandle(handle, out info) ||
                    !GetFileInformationByHandleEx(handle, 0, out basic, (uint)Marshal.SizeOf(typeof(BasicInfo)))) return false;
                // Whole cache folders must be ordinary local data, including every descendant.
                if (wholeTree && (info.Attributes & 0x00441000u) != 0) return false;
                if ((info.Attributes & DirectoryOrReparse) != (Directory ? 0x10u : 0u) || info.Volume != expectedDevice ||
                    (((ulong)info.IndexHigh << 32) | info.IndexLow) != expectedIndex ||
                    (!Directory && (((ulong)info.SizeHigh << 32) | info.SizeLow) != (ulong)Size) ||
                    (basic.Write - UnixFileTimeOffset) != modifiedNs / 100 ||
                    (basic.Change - UnixFileTimeOffset) != changedNs / 100) return false;
                var finalPath = new StringBuilder(32768);
                uint length = GetFinalPathNameByHandle(handle, finalPath, (uint)finalPath.Capacity, 0);
                return length > 0 && length < finalPath.Capacity &&
                    String.Equals(finalPath.ToString(), @"\\?\" + Path, StringComparison.OrdinalIgnoreCase);
            }
        }
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class Sink : ISink {
        readonly Candidate item;
        public bool Recycled;
        public bool PermissionDenied;
        public Sink(Candidate item) { this.item = item; }
        public int StartOperations() { return 0; }
        public int FinishOperations(int result) { return 0; }
        public int PreRenameItem(uint f, IntPtr i, IntPtr n) { return Refused; }
        public int PostRenameItem(uint f, IntPtr i, IntPtr n, int r, IntPtr c) { return 0; }
        public int PreMoveItem(uint f, IntPtr i, IntPtr d, IntPtr n) { return Refused; }
        public int PostMoveItem(uint f, IntPtr i, IntPtr d, IntPtr n, int r, IntPtr c) { return 0; }
        public int PreCopyItem(uint f, IntPtr i, IntPtr d, IntPtr n) { return Refused; }
        public int PostCopyItem(uint f, IntPtr i, IntPtr d, IntPtr n, int r, IntPtr c) { return 0; }
        public int PreDeleteItem(uint flags, IntPtr pointer) {
            if ((flags & RecycleIfPossible) == 0 || pointer == IntPtr.Zero) return unchecked((int)0x80004004);
            try {
                string proposed;
                ((IShellItem)Marshal.GetObjectForIUnknown(pointer)).GetDisplayName(FileSystemPath, out proposed);
                bool denied = false;
                bool current = String.Equals(proposed, item.Path, StringComparison.OrdinalIgnoreCase) && item.Current(out denied);
                PermissionDenied = denied;
                return current ? 0 : unchecked((int)0x80004004);
            } catch { return unchecked((int)0x80004004); }
        }
        public int PostDeleteItem(uint f, IntPtr i, int r, IntPtr c) {
            Recycled = r >= 0 && c != IntPtr.Zero;
            if (!Recycled && IsPermissionError(r)) PermissionDenied = true;
            return 0;
        }
        public int PreNewItem(uint f, IntPtr d, IntPtr n) { return Refused; }
        public int PostNewItem(uint f, IntPtr d, IntPtr n, IntPtr t, uint a, int r, IntPtr c) { return 0; }
        public int UpdateProgress(uint total, uint done) { return 0; }
        public int ResetTimer() { return 0; }
        public int PauseTimer() { return 0; }
        public int ResumeTimer() { return 0; }
    }

    public static string[] Run(Candidate[] items) {
        var operation = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("3ad05575-8857-4850-9277-11b85bdb8e09")));
        var queued = new List<IShellItem>();
        var sinks = new Sink[items.Length];
        var outcomes = new string[items.Length];
        try {
            operation.SetOperationFlags(AllowUndo | Silent | NoErrorUI | NoConnectedElements | WantNukeWarning | RecycleOnDelete);
            var iid = typeof(IShellItem).GUID;
            for (int i = 0; i < items.Length; i++) {
                bool denied;
                if (!items[i].Current(out denied)) { outcomes[i] = denied ? "permission" : "unconfirmed"; continue; }
                try {
                    IShellItem item;
                    SHCreateItemFromParsingName(items[i].Path, IntPtr.Zero, ref iid, out item);
                    queued.Add(item);
                    var sink = new Sink(items[i]);
                    operation.DeleteItem(item, sink);
                    sinks[i] = sink;
                } catch (COMException error) { outcomes[i] = IsPermissionError(error.HResult) ? "permission" : "unconfirmed"; }
            }
            if (queued.Count > 0) {
                try { operation.PerformOperations(); } catch (COMException) {}
            }
            for (int i = 0; i < sinks.Length; i++) {
                if (sinks[i] != null) outcomes[i] = sinks[i].Recycled ? "recycled" : sinks[i].PermissionDenied ? "permission" : "unconfirmed";
                if (outcomes[i] == null) outcomes[i] = "unconfirmed";
            }
            return outcomes;
        } finally {
            foreach (var item in queued) Marshal.ReleaseComObject(item);
            Marshal.ReleaseComObject(operation);
        }
    }

    public static string RecycleVerifiedDirectory(string path) {
        Candidate item;
        using (var handle = CreateFile(path, FileReadAttributes | DeleteAccess, ShareAll, IntPtr.Zero, OpenExisting,
            OpenReparsePoint | BackupSemantics, IntPtr.Zero)) {
            if (handle.IsInvalid) return IsPermissionError(Marshal.GetLastWin32Error()) ? "permission" : "unconfirmed";
            FileInfo info;
            BasicInfo basic;
            if (!GetFileInformationByHandle(handle, out info) ||
                !GetFileInformationByHandleEx(handle, 0, out basic, (uint)Marshal.SizeOf(typeof(BasicInfo))) ||
                (info.Attributes & DirectoryOrReparse) != 0x10) return "unconfirmed";
            item = new Candidate {
                Path = path, Directory = true, Device = info.Volume.ToString(),
                Index = (((ulong)info.IndexHigh << 32) | info.IndexLow).ToString(),
                ModifiedNs = ((basic.Write - UnixFileTimeOffset) * 100).ToString(),
                ChangedNs = ((basic.Change - UnixFileTimeOffset) * 100).ToString()
            };
        }
        return Run(new Candidate[] { item })[0];
    }
}
