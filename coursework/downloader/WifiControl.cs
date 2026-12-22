#nullable enable
using System;
using System.ComponentModel;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;

namespace Fdbt
{
    public sealed record WifiInterface(string Id, string Name, string State, string[] IPv4, string[] Profiles);

    public static class WifiControl
    {
        // Native Wi-Fi owns associations. Profile names are read without requesting keys.
        private enum InterfaceState { NotReady, Connected, AdHoc, Disconnecting, Disconnected, Associating, Discovering, Authenticating }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct InterfaceInfo
        {
            public Guid Id;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Description;
            public InterfaceState State;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct ProfileInfo
        {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Name;
            public uint Flags;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct ConnectionParameters
        {
            public int Mode;
            [MarshalAs(UnmanagedType.LPWStr)] public string Profile;
            public IntPtr Ssid;
            public IntPtr BssidList;
            public int BssType;
            public uint Flags;
        }

        [DllImport("wlanapi.dll")] private static extern int WlanOpenHandle(uint version, IntPtr reserved, out uint negotiated, out IntPtr handle);
        [DllImport("wlanapi.dll")] private static extern int WlanCloseHandle(IntPtr handle, IntPtr reserved);
        [DllImport("wlanapi.dll")] private static extern int WlanEnumInterfaces(IntPtr handle, IntPtr reserved, out IntPtr list);
        [DllImport("wlanapi.dll")] private static extern int WlanGetProfileList(IntPtr handle, ref Guid id, IntPtr reserved, out IntPtr list);
        [DllImport("wlanapi.dll")] private static extern int WlanConnect(IntPtr handle, ref Guid id, ref ConnectionParameters parameters, IntPtr reserved);
        [DllImport("wlanapi.dll")] private static extern void WlanFreeMemory(IntPtr memory);

        private sealed class Session : IDisposable
        {
            public readonly IntPtr Handle;
            public Session() => Check(WlanOpenHandle(2, IntPtr.Zero, out _, out Handle), "Open Windows Wi-Fi service");
            public void Dispose() => WlanCloseHandle(Handle, IntPtr.Zero);
        }

        private static void Check(int code, string operation)
        {
            if (code != 0) throw new Win32Exception(code, $"{operation}: {new Win32Exception(code).Message} ({code})");
        }

        private static T[] ReadList<T>(IntPtr memory) where T : struct
        {
            try
            {
                int count = Marshal.ReadInt32(memory);
                int size = Marshal.SizeOf<T>();
                var list = new T[count];
                // Both WLAN lists begin with a DWORD count and DWORD index.
                for (int i = 0; i < count; i++) list[i] = Marshal.PtrToStructure<T>(IntPtr.Add(memory, 8 + i * size));
                return list;
            }
            finally { WlanFreeMemory(memory); }
        }

        private static InterfaceInfo[] Interfaces(IntPtr handle)
        {
            Check(WlanEnumInterfaces(handle, IntPtr.Zero, out var list), "List Wi-Fi adapters");
            return ReadList<InterfaceInfo>(list);
        }

        private static string[] Profiles(IntPtr handle, Guid id)
        {
            Check(WlanGetProfileList(handle, ref id, IntPtr.Zero, out var list), "List saved Wi-Fi profiles");
            return ReadList<ProfileInfo>(list).Select(profile => profile.Name).ToArray();
        }

        public static WifiInterface[] List()
        {
            using var session = new Session();
            var nics = NetworkInterface.GetAllNetworkInterfaces();
            return Interfaces(session.Handle).Select(item =>
            {
                var nic = nics.FirstOrDefault(candidate => Guid.TryParse(candidate.Id, out var id) && id == item.Id);
                var ips = nic?.GetIPProperties().UnicastAddresses.Select(entry => entry.Address)
                    .Where(addr => addr.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(addr))
                    .Select(addr => addr.ToString()).Where(addr => !addr.StartsWith("169.254.")).ToArray() ?? Array.Empty<string>();
                return new WifiInterface(item.Id.ToString(), nic?.Name ?? item.Description, item.State.ToString(), ips,
                    Profiles(session.Handle, item.Id));
            }).ToArray();
        }

        public static void Connect(string interfaceId, string profile)
        {
            if (!Guid.TryParse(interfaceId, out var id)) throw new ArgumentException("Invalid Wi-Fi adapter ID.");
            using var session = new Session();
            if (!Interfaces(session.Handle).Any(item => item.Id == id)) throw new ArgumentException("Wi-Fi adapter is unavailable.");
            if (!Profiles(session.Handle, id).Contains(profile, StringComparer.Ordinal))
                throw new ArgumentException("Select a profile already saved on that adapter in Windows.");
            var parameters = new ConnectionParameters { Mode = 0, Profile = profile, BssType = 1 };
            Check(WlanConnect(session.Handle, ref id, ref parameters, IntPtr.Zero), "Request a Wi-Fi association");
        }
    }
}
