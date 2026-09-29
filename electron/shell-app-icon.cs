using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

[ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellItemImageFactory {
    [PreserveSig] int GetImage(Size size, int flags, out IntPtr bitmap);
}

public static class ShellIconProbe {
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeBitmap {
        public int Type, Width, Height, WidthBytes;
        public ushort Planes, BitsPixel;
        public IntPtr Bits;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapHeader {
        public uint Size;
        public int Width, Height;
        public ushort Planes, BitsPixel;
        public uint Compression, SizeImage;
        public int XPelsPerMeter, YPelsPerMeter;
        public uint ClrUsed, ClrImportant;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(string name, IntPtr context, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory item);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr value);
    [DllImport("gdi32.dll", EntryPoint = "GetObjectW")]
    private static extern int GetBitmapObject(IntPtr bitmap, int size, out NativeBitmap description);
    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateCompatibleDC(IntPtr device);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteDC(IntPtr device);
    [DllImport("gdi32.dll")]
    private static extern int GetDIBits(IntPtr device, IntPtr bitmap, uint first, uint count, IntPtr pixels, ref BitmapHeader info, uint usage);
    [DllImport("msi.dll", CharSet = CharSet.Unicode, EntryPoint = "MsiGetProductInfoW")]
    private static extern uint MsiGetProductInfo(string productCode, string property, StringBuilder value, ref uint length);

    public static string ReadMsiIconPath(string productCode) {
        Guid id;
        if (!Guid.TryParse(productCode, out id)) return String.Empty;
        var code = id.ToString("B").ToUpperInvariant();
        uint length = 1024;
        var value = new StringBuilder(1025);
        var status = MsiGetProductInfo(code, "ProductIcon", value, ref length);
        if (status == 234 && length < 4096) {
            value = new StringBuilder((int)length + 1);
            status = MsiGetProductInfo(code, "ProductIcon", value, ref length);
        }
        return status == 0 ? value.ToString().Trim() : String.Empty;
    }

    public static byte[] ReadIcon(string appId) {
        if (String.IsNullOrWhiteSpace(appId) || appId.Length > 500 || appId.IndexOfAny(new char[]{ '\\', '/', '\r', '\n', '\0' }) >= 0) return null;
        var iid = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
        IShellItemImageFactory item = null;
        IntPtr bitmap = IntPtr.Zero;
        try {
            SHCreateItemFromParsingName("shell:AppsFolder\\" + appId, IntPtr.Zero, ref iid, out item);
            var hr = item.GetImage(new Size(64, 64), 0x4, out bitmap);
            if (hr < 0 || bitmap == IntPtr.Zero) return null;
            NativeBitmap description;
            if (GetBitmapObject(bitmap, Marshal.SizeOf(typeof(NativeBitmap)), out description) == 0) return null;
            if (description.Width < 1 || description.Height < 1 || description.Width > 256 || description.Height > 256) return null;
            var width = description.Width;
            var height = description.Height;
            var length = width * height * 4;
            var info = new BitmapHeader { Size = (uint)Marshal.SizeOf(typeof(BitmapHeader)), Width = width, Height = -height, Planes = 1, BitsPixel = 32 };
            var device = CreateCompatibleDC(IntPtr.Zero);
            var pixels = Marshal.AllocHGlobal(length);
            try {
                if (device == IntPtr.Zero || GetDIBits(device, bitmap, 0, (uint)height, pixels, ref info, 0) != height) return null;
                var rgba = new byte[length];
                Marshal.Copy(pixels, rgba, 0, length);
                using (var image = new Bitmap(width, height, PixelFormat.Format32bppPArgb)) {
                    var locked = image.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
                    try { Marshal.Copy(rgba, 0, locked.Scan0, length); }
                    finally { image.UnlockBits(locked); }
                    using (var output = new MemoryStream()) {
                        image.Save(output, ImageFormat.Png);
                        return output.ToArray();
                    }
                }
            } finally {
                Marshal.FreeHGlobal(pixels);
                if (device != IntPtr.Zero) DeleteDC(device);
            }
        } catch { return null; }
        finally {
            if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
            if (item != null) Marshal.ReleaseComObject(item);
        }
    }

    [STAThread]
    public static int Main(string[] args) {
        if (args.Length != 2) return 2;
        var bytes = ReadIcon(args[0]);
        if (bytes == null || bytes.Length < 100) return 1;
        File.WriteAllBytes(args[1], bytes);
        Console.WriteLine("icon-bytes=" + bytes.Length);
        return 0;
    }
}
