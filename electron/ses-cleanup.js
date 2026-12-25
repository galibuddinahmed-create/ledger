import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseCaptureName } from '../shared/ses-capture.js';

const run = promisify(execFile);

// Keep the handle open from verification through disposition. A path-based
// unlink could delete the next screenshot if MT5 reused the filename.
const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

public static class LedgerScreenshotCleanup
{
    const uint GenericRead = 0x80000000;
    const uint DeleteAccess = 0x00010000;
    const uint ShareRead = 1;
    const uint OpenExisting = 3;
    const uint OpenReparsePoint = 0x00200000;
    const uint Directory = 0x10;
    const uint ReparsePoint = 0x400;
    const int FileDispositionInfo = 4;
    const int FileAttributeTagInfo = 9;

    [StructLayout(LayoutKind.Sequential)]
    struct FileInfo
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
        public uint VolumeSerialNumber, SizeHigh, SizeLow, NumberOfLinks, IndexHigh, IndexLow;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct TagInfo
    {
        public uint Attributes, Tag;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(
        string filename, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfo info);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, out TagInfo info, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle file, int kind, ref byte info, uint size);

    static bool SameOriginal(FileInfo info, ulong device, ulong inode, double mtime)
    {
        ulong index = ((ulong)info.IndexHigh << 32) | info.IndexLow;
        long ticks = ((long)info.LastWriteTime.dwHighDateTime << 32) | (uint)info.LastWriteTime.dwLowDateTime;
        long unixNanoseconds = checked((ticks - 116444736000000000L) * 100);
        return (info.Attributes & Directory) == 0 && info.NumberOfLinks == 1 &&
            info.VolumeSerialNumber == device && index == inode &&
            ((double)unixNanoseconds / 1000000) == mtime;
    }

    public static string Remove(string filename, string device, string inode, string mtime, string sha256)
    {
        ulong expectedDevice = ulong.Parse(device, CultureInfo.InvariantCulture);
        ulong expectedInode = ulong.Parse(inode, CultureInfo.InvariantCulture);
        double expectedMtime = double.Parse(mtime, CultureInfo.InvariantCulture);
        using (SafeFileHandle file = CreateFile(filename, GenericRead | DeleteAccess, ShareRead,
            IntPtr.Zero, OpenExisting, OpenReparsePoint, IntPtr.Zero))
        {
            if (file.IsInvalid)
            {
                int error = Marshal.GetLastWin32Error();
                return error == 2 || error == 3 ? "changed" : "retry";
            }

            FileInfo info;
            if (!GetFileInformationByHandle(file, out info)) return "retry";
            if (!SameOriginal(info, expectedDevice, expectedInode, expectedMtime)) return "changed";
            if ((info.Attributes & ReparsePoint) != 0)
            {
                TagInfo tag;
                if (!GetFileInformationByHandleEx(file, FileAttributeTagInfo, out tag, 8)) return "retry";
                // Allow only IO_REPARSE_TAG_CLOUD and CLOUD_1 through CLOUD_F.
                if ((tag.Tag & 0xffff0fffU) != 0x9000001aU) return "changed";
            }

            using (FileStream stream = new FileStream(file, FileAccess.Read))
            using (SHA256 hash = SHA256.Create())
            {
                string actualHash = BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "");
                if (!String.Equals(actualHash, sha256, StringComparison.OrdinalIgnoreCase)) return "changed";
                if (!GetFileInformationByHandle(file, out info)) return "retry";
                if (!SameOriginal(info, expectedDevice, expectedInode, expectedMtime)) return "changed";
                byte deleteFile = 1;
                return SetFileInformationByHandle(file, FileDispositionInfo, ref deleteFile, 1)
                    ? "deleted" : "retry";
            }
        }
    }
}
'@
$inputData = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:LEDGER_SCREENSHOT_CLEANUP)))
[LedgerScreenshotCleanup]::Remove($inputData.filename, $inputData.dev, $inputData.ino, $inputData.mtimeMs, $inputData.sha256)
`;

const encodedScript = Buffer.from(script, 'utf16le').toString('base64');

export async function removeOriginal({ dir, name, mtimeMs, sha256, dev, ino }) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) ||
      !parseCaptureName(name) || !name.toLowerCase().endsWith('.png') ||
      /[<>:"/\\|?*]/.test(name) || Array.from(name).some(char => char.charCodeAt(0) < 32) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i.test(name) ||
      typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256) ||
      typeof dev !== 'string' || !/^\d{1,10}$/.test(dev) ||
      typeof ino !== 'string' || !/^[1-9]\d{0,19}$/.test(ino) ||
      !Number.isFinite(mtimeMs)) {
    return 'changed';
  }

  if (process.platform !== 'win32' || !process.env.SystemRoot) return 'retry';

  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const request = {
    filename: path.join(dir, name), dev, ino, mtimeMs: String(mtimeMs), sha256,
  };
  try {
    const { stdout } = await run(powershell, [
      '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedScript,
    ], {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 64 * 1024,
      env: {
        ...process.env,
        LEDGER_SCREENSHOT_CLEANUP: Buffer.from(JSON.stringify(request)).toString('base64'),
      },
    });
    const status = stdout.trim();
    return status === 'deleted' || status === 'changed' ? status : 'retry';
  } catch {
    return 'retry';
  }
}
