#nullable enable
using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Fdbt.Systemwide;

public sealed record UplinkPath(string Name, string AdapterId, string GatewayListen, string GatewayPeer, string Relay,
    string? GatewayToken = null);

// Forward opaque tunnel datagrams between a local gateway and a fixed relay on one Windows adapter per path.
public static class UplinkBridge
{
    private const SocketOptionName IpUnicastIf = (SocketOptionName)31;
    private const int BufferSize = 65_507;
    private static readonly TimeSpan AdapterInterval = TimeSpan.FromSeconds(1);

    private sealed record Path(UplinkPath Config, IPEndPoint Listen, IPEndPoint Peer, IPEndPoint Relay, byte[]? Token);
    private sealed record Binding(int Index, IPAddress Address, string Gateways);
    private sealed class Counters
    {
        public long ToRelayBytes;
        public long ToRelayDatagrams;
        public long ToGatewayBytes;
        public long ToGatewayDatagrams;
    }

    public static async Task RunAsync(string configFile, CancellationToken cancellation)
    {
        var configs = JsonSerializer.Deserialize<UplinkPath[]>(File.ReadAllText(configFile),
            new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? throw new ArgumentException("Missing paths.");
        if (configs.Length != 2 || configs.Any(p => p is null || string.IsNullOrWhiteSpace(p.Name)
                                                            || string.IsNullOrWhiteSpace(p.AdapterId)) ||
            configs.Select(p => p.Name).Distinct(StringComparer.OrdinalIgnoreCase).Count() != 2 ||
            configs.Select(p => p.AdapterId).Distinct(StringComparer.OrdinalIgnoreCase).Count() != 2)
            throw new ArgumentException("Define two named paths with distinct Windows adapter IDs.");

        var paths = configs.Select(p => new Path(p, Endpoint(p.GatewayListen, allowEphemeralPort: true), Endpoint(p.GatewayPeer), Endpoint(p.Relay),
            GatewayToken(p.GatewayToken))).ToArray();
        if ((paths[0].Listen.Port != 0 && paths[0].Listen.Equals(paths[1].Listen)) || paths[0].Peer.Equals(paths[1].Peer))
            throw new ArgumentException("Each path needs its own local gateway endpoints.");
        if (paths.Any(p => p.Listen.Equals(p.Peer) || paths.Any(q => p.Relay.Equals(q.Listen) || p.Relay.Equals(q.Peer))))
            throw new ArgumentException("Gateway and relay endpoints must be separate.");

        // Acquire both local ports before starting either path, so an invalid configuration fails atomically.
        using var gatewayA = OpenGateway(paths[0]);
        using var gatewayB = OpenGateway(paths[1]);
        using var stopped = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        var tasks = new[] { WatchPath(paths[0], gatewayA, stopped.Token), WatchPath(paths[1], gatewayB, stopped.Token) };
        try
        {
            await await Task.WhenAny(tasks);
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        finally
        {
            stopped.Cancel();
            try { await Task.WhenAll(tasks); }
            catch (OperationCanceledException) when (stopped.IsCancellationRequested) { }
        }
    }

    private static IPEndPoint Endpoint(string? value, bool allowEphemeralPort = false)
    {
        if (value is null || !IPEndPoint.TryParse(value, out var endpoint) || endpoint.AddressFamily != AddressFamily.InterNetwork ||
            (endpoint.Port == 0 && !allowEphemeralPort) || !IsUnicast(endpoint.Address))
            throw new ArgumentException($"Use an IPv4 unicast endpoint with an explicit port: {value}");
        return endpoint;
    }

    private static byte[]? GatewayToken(string? value)
    {
        if (value is null) return null;
        if (value.Length != 64 || !value.All(Uri.IsHexDigit))
            throw new ArgumentException("GatewayToken must be a 32-byte hexadecimal token.");
        return Convert.FromHexString(value);
    }

    private static bool IsUnicast(IPAddress address)
    {
        byte[] bytes = address.GetAddressBytes();
        return bytes[0] is > 0 and < 224 && !(bytes[0] == 169 && bytes[1] == 254);
    }

    private static Socket OpenGateway(Path path)
    {
        var socket = CreateSocket();
        try
        {
            socket.Bind(path.Listen);
            // A connected UDP socket accepts datagrams only from the configured gateway endpoint.
            socket.Connect(path.Peer);
            return socket;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    private static Socket CreateSocket()
    {
        var socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
        try
        {
            socket.ExclusiveAddressUse = true;
            socket.ReceiveBufferSize = 1_048_576;
            socket.SendBufferSize = 1_048_576;
            // An ICMP Port Unreachable must not close the forwarding path while either peer is restarting.
            socket.IOControl(unchecked((int)0x9800000C), new byte[4], null); // SIO_UDP_CONNRESET
            return socket;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    private static Binding? ResolveBinding(Path path)
    {
        var adapter = NetworkInterface.GetAllNetworkInterfaces().FirstOrDefault(n =>
            StringComparer.OrdinalIgnoreCase.Equals(n.Id, path.Config.AdapterId));
        if (adapter is null || adapter.OperationalStatus != OperationalStatus.Up ||
            !adapter.Supports(NetworkInterfaceComponent.IPv4))
            return null;
        var properties = adapter.GetIPProperties();
        var destinationIsLoopback = IPAddress.IsLoopback(path.Relay.Address);
        var candidates = properties.UnicastAddresses.Where(address => address.Address.AddressFamily == AddressFamily.InterNetwork &&
            address.DuplicateAddressDetectionState == DuplicateAddressDetectionState.Preferred && IsUnicast(address.Address) &&
            IPAddress.IsLoopback(address.Address) == destinationIsLoopback).Select(a => a.Address).ToArray();
        // An ambiguous source is left offline so the path cannot silently migrate to a different address.
        if (candidates.Length != 1) return null;
        var gateways = properties.GatewayAddresses.Select(gateway => gateway.Address)
            .Where(address => address.AddressFamily == AddressFamily.InterNetwork)
            .Select(address => address.ToString()).OrderBy(address => address, StringComparer.Ordinal);
        return new Binding(properties.GetIPv4Properties().Index, candidates[0], string.Join(",", gateways));
    }

    private static Socket OpenRelay(Path path, Binding binding)
    {
        var socket = CreateSocket();
        try
        {
            // Winsock sets IP_UNICAST_IF in network byte order and reads it in host byte order.
            socket.SetSocketOption(SocketOptionLevel.IP, IpUnicastIf, IPAddress.HostToNetworkOrder(binding.Index));
            if ((int)socket.GetSocketOption(SocketOptionLevel.IP, IpUnicastIf)! != binding.Index)
                throw new InvalidOperationException("Winsock did not retain the interface binding.");
            socket.Bind(new IPEndPoint(binding.Address, 0));
            socket.Connect(path.Relay);
            if (socket.LocalEndPoint is not IPEndPoint local || !local.Address.Equals(binding.Address))
                throw new InvalidOperationException("Winsock did not retain the selected source address.");
            return socket;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    private static async Task WatchPath(Path path, Socket gateway, CancellationToken cancellation)
    {
        string? lastFailure = null;
        var counters = new Counters();
        while (!cancellation.IsCancellationRequested)
        {
            try
            {
                var binding = ResolveBinding(path) ?? throw new InvalidOperationException("Adapter unavailable or IPv4 source ambiguous.");
                using var relay = OpenRelay(path, binding);
                lastFailure = null;
                Emit(path, "bound", new
                {
                    binding.Index, source = relay.LocalEndPoint!.ToString(), relay = path.Relay.ToString(),
                    gateway = gateway.LocalEndPoint!.ToString()
                });
                await Forward(path, binding, gateway, relay, counters, cancellation);
            }
            catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { break; }
            catch (Exception error) when (error is SocketException or NetworkInformationException or InvalidOperationException)
            {
                if (error.Message != lastFailure)
                {
                    Emit(path, "unavailable", new { reason = error.Message });
                    lastFailure = error.Message;
                }
            }
            await Task.Delay(AdapterInterval, cancellation);
        }
    }

    private static async Task Forward(Path path, Binding binding, Socket gateway, Socket relay, Counters counters,
        CancellationToken cancellation)
    {
        using var session = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        if (path.Token is not null)
            await gateway.SendAsync(path.Token.AsMemory(), SocketFlags.None, session.Token);
        var tasks = new[]
        {
            CopyDatagrams(gateway, relay, counters, toRelay: true, session.Token),
            CopyDatagrams(relay, gateway, counters, toRelay: false, session.Token),
            WatchBinding(path, binding, gateway, counters, session.Token)
        };
        try
        {
            await await Task.WhenAny(tasks);
        }
        finally
        {
            session.Cancel();
            try { await Task.WhenAll(tasks); }
            catch (OperationCanceledException) when (session.IsCancellationRequested) { }
            EmitCounters(path, counters);
        }
    }

    private static async Task WatchBinding(Path path, Binding binding, Socket gateway, Counters counters,
        CancellationToken cancellation)
    {
        using var timer = new PeriodicTimer(AdapterInterval);
        while (await timer.WaitForNextTickAsync(cancellation))
        {
            EmitCounters(path, counters);
            if (ResolveBinding(path) != binding)
            {
                Emit(path, "binding_changed", new { binding.Index, source = binding.Address.ToString() });
                return;
            }
            if (path.Token is not null)
                await gateway.SendAsync(path.Token.AsMemory(), SocketFlags.None, cancellation);
        }
    }

    private static async Task CopyDatagrams(Socket source, Socket destination, Counters counters, bool toRelay,
        CancellationToken cancellation)
    {
        var buffer = new byte[BufferSize];
        while (true)
        {
            int length = await source.ReceiveAsync(buffer.AsMemory(), SocketFlags.None, cancellation);
            await destination.SendAsync(buffer.AsMemory(0, length), SocketFlags.None, cancellation);
            if (toRelay)
            {
                Interlocked.Add(ref counters.ToRelayBytes, length);
                Interlocked.Increment(ref counters.ToRelayDatagrams);
            }
            else
            {
                Interlocked.Add(ref counters.ToGatewayBytes, length);
                Interlocked.Increment(ref counters.ToGatewayDatagrams);
            }
        }
    }

    private static void EmitCounters(Path path, Counters counters) => Emit(path, "counters", new
    {
        toRelayBytes = Interlocked.Read(ref counters.ToRelayBytes),
        toRelayDatagrams = Interlocked.Read(ref counters.ToRelayDatagrams),
        toGatewayBytes = Interlocked.Read(ref counters.ToGatewayBytes),
        toGatewayDatagrams = Interlocked.Read(ref counters.ToGatewayDatagrams)
    });

    private static void Emit(Path path, string kind, object data) => Console.WriteLine(JsonSerializer.Serialize(new
    {
        path = path.Config.Name, kind, utc = DateTimeOffset.UtcNow, data
    }));
}
