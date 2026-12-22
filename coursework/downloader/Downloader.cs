#nullable enable
using System;
using System.Buffers;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace Fdbt
{
    public sealed record Adapter(string Name, string Type, int Index, string IPv4, string? Description = null, bool HasIpv4Gateway = false);

    public static class Downloader
    {
        private sealed record Piece(long Start, long End, int Retries = 0)
        {
            public long Length => End - Start + 1;
        }

        private sealed record Representation(long Length, string? ETag, Uri Resource, string FileName);
        private sealed record ProbeResult(Representation? File, string? Fallback, bool Reachable = true, double OriginPauseMs = 0);
        private sealed record Attempt(bool Success, bool Fatal, string? Error, long Preserved = 0, double OriginPauseMs = 0);

        private sealed class ProtocolException : IOException
        {
            public ProtocolException(string message) : base(message) { }
        }

        private sealed class DestinationException : IOException
        {
            public DestinationException(IOException inner) : base($"Could not write the destination file: {inner.Message}", inner) { }
        }

        private sealed class TemporaryOriginException : HttpRequestException
        {
            public readonly double PauseMs;
            public TemporaryOriginException(int status, double pauseMs) : base($"Origin returned HTTP {status}.") => PauseMs = pauseMs;
        }

        private sealed class Telemetry : IDisposable
        {
            private readonly Stopwatch clock = Stopwatch.StartNew();
            private readonly StreamWriter output;
            public double ElapsedMs => clock.Elapsed.TotalMilliseconds;

            public Telemetry(string path)
            {
                output = new StreamWriter(new FileStream(path, FileMode.CreateNew, FileAccess.Write,
                    FileShare.Read), new UTF8Encoding(false)) { AutoFlush = true };
            }

            public void Emit(string kind, object data)
            {
                lock (output)
                {
                    output.WriteLine(JsonSerializer.Serialize(new
                    {
                        kind, utc = DateTimeOffset.UtcNow, elapsedMs = ElapsedMs, data
                    }));
                }
            }

            public void Dispose() => output.Dispose();
        }

        private sealed class Link : IDisposable
        {
            // Winsock IP_UNICAST_IF takes the index in network byte order, but reads it back in host byte order.
            private const SocketOptionName IpUnicastIf = (SocketOptionName)31;
            private readonly NetworkInterface? network;
            private readonly Telemetry telemetry;
            public readonly Adapter Adapter;
            public readonly HttpClient Client;
            public long Received;
            public long Committed;
            public long PreviousReceived;
            public long Chunks;
            public long Failures;
            public int ConsecutiveFailures;
            public double ReadyAtMs;
            public bool Retired;
            public double BytesPerSecond;
            public long? AdapterRxStart;
            public long? AdapterTxStart;

            public Link(Adapter adapter, NetworkInterface? network, Telemetry telemetry)
            {
                Adapter = adapter;
                this.network = network;
                this.telemetry = telemetry;
                Client = new HttpClient(new SocketsHttpHandler
                {
                    AllowAutoRedirect = false,
                    AutomaticDecompression = DecompressionMethods.None,
                    UseProxy = false,
                    MaxResponseDrainSize = 0,
                    MaxConnectionsPerServer = 1,
                    ConnectCallback = ConnectAsync
                }) { Timeout = Timeout.InfiniteTimeSpan };
            }

            private async ValueTask<Stream> ConnectAsync(SocketsHttpConnectionContext context, CancellationToken token)
            {
                IPAddress source = IPAddress.Parse(Adapter.IPv4);
                var destination = context.DnsEndPoint;
                IPAddress[] addresses = IPAddress.TryParse(destination.Host, out IPAddress? literal)
                    ? new[] { literal }
                    : await Dns.GetHostAddressesAsync(destination.Host, AddressFamily.InterNetwork, token);
                SocketException? last = null;
                foreach (IPAddress address in addresses.Where(a => a.AddressFamily == AddressFamily.InterNetwork))
                {
                    if (network == null && !IPAddress.IsLoopback(address))
                        throw new InvalidOperationException("Fixture connections must remain on loopback.");
                    var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
                    try
                    {
                        int? pin = null;
                        if (network != null)
                        {
                            socket.SetSocketOption(SocketOptionLevel.IP, IpUnicastIf, IPAddress.HostToNetworkOrder(Adapter.Index));
                            pin = (int)socket.GetSocketOption(SocketOptionLevel.IP, IpUnicastIf)!;
                            if (pin != Adapter.Index) throw new InvalidOperationException("Winsock did not retain the interface pin.");
                        }
                        socket.Bind(new IPEndPoint(source, 0));
                        await socket.ConnectAsync(new IPEndPoint(address, destination.Port), token);
                        var local = (IPEndPoint)socket.LocalEndPoint!;
                        if (!local.Address.Equals(source)) throw new InvalidOperationException("Unexpected source address.");
                        telemetry.Emit("connection", new
                        {
                            Adapter.Index, source = local.ToString(), remote = socket.RemoteEndPoint!.ToString(),
                            windowsUnicastIf = pin
                        });
                        return new NetworkStream(socket, ownsSocket: true);
                    }
                    catch (SocketException error)
                    {
                        socket.Dispose();
                        last = error;
                    }
                    catch
                    {
                        socket.Dispose();
                        throw;
                    }
                }
                throw new HttpRequestException("Could not open an IPv4 connection on the selected path.", last);
            }

            public (long? Rx, long? Tx) AdapterBytes()
            {
                try
                {
                    var stats = network?.GetIPStatistics();
                    return (stats?.BytesReceived, stats?.BytesSent);
                }
                catch (NetworkInformationException) { return (null, null); }
            }

            public void Dispose() => Client.Dispose();
        }

        private static IEnumerable<(Adapter Adapter, NetworkInterface Network)> Discover()
        {
            foreach (var network in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (network.OperationalStatus != OperationalStatus.Up || !network.Supports(NetworkInterfaceComponent.IPv4))
                    continue;
                var properties = network.GetIPProperties();
                int index = properties.GetIPv4Properties().Index;
                bool hasGateway = properties.GatewayAddresses.Any(gateway => gateway.Address.AddressFamily == AddressFamily.InterNetwork &&
                    !gateway.Address.Equals(IPAddress.Any));
                foreach (var address in properties.UnicastAddresses.Select(a => a.Address))
                {
                    if (address.AddressFamily != AddressFamily.InterNetwork || IPAddress.IsLoopback(address)) continue;
                    var bytes = address.GetAddressBytes();
                    if (bytes[0] == 169 && bytes[1] == 254) continue;
                    yield return (new Adapter(network.Name, network.NetworkInterfaceType.ToString(), index,
                        address.ToString(), network.Description, hasGateway), network);
                }
            }
        }

        public static Adapter[] ListAdapters() => Discover().Select(item => item.Adapter).ToArray();

        private static HttpRequestMessage Request(Uri uri, Piece? piece, string? etag)
        {
            var request = new HttpRequestMessage(HttpMethod.Get, uri)
            {
                Version = HttpVersion.Version11,
                VersionPolicy = HttpVersionPolicy.RequestVersionExact
            };
            if (piece != null) request.Headers.Range = new RangeHeaderValue(piece.Start, piece.End);
            request.Headers.AcceptEncoding.ParseAdd("identity");
            if (etag != null) request.Headers.IfMatch.Add(EntityTagHeaderValue.Parse(etag));
            return request;
        }

        private static bool IsHttpUri(Uri uri) => uri.IsAbsoluteUri &&
            (uri.Scheme == "http" || uri.Scheme == "https") && uri.UserInfo.Length == 0;

        private static async Task<HttpResponseMessage> SendAsync(Link link, Uri uri, Piece? piece, string? etag,
            bool followRedirects, CancellationToken cancel)
        {
            for (int hop = 0; ; hop++)
            {
                using var request = Request(uri, piece, etag);
                var response = await link.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel);
                if (!followRedirects || response.StatusCode is not (HttpStatusCode.Moved or HttpStatusCode.Redirect or
                    HttpStatusCode.SeeOther or HttpStatusCode.TemporaryRedirect or HttpStatusCode.PermanentRedirect))
                    return response;
                var location = response.Headers.Location;
                response.Dispose();
                if (hop >= 8 || location == null || !Uri.TryCreate(uri, location, out var target) || !IsHttpUri(target) ||
                    (uri.Scheme == "https" && target.Scheme != "https"))
                    throw new ProtocolException("The file URL returned an invalid redirect, a redirect loop, or an HTTPS downgrade.");
                uri = target;
            }
        }

        private static string FileName(HttpResponseMessage response, Uri resource)
        {
            var disposition = response.Content.Headers.ContentDisposition;
            string name = disposition?.FileNameStar ?? disposition?.FileName ?? Uri.UnescapeDataString(resource.Segments.LastOrDefault() ?? "");
            name = name.Trim('"').Replace('\\', '/').Split('/').Last();
            if (name.Length > 240) name = name[..240];
            return string.IsNullOrWhiteSpace(name) || name is "." or ".." ? "download.bin" : name;
        }

        private static bool IsIdentity(HttpResponseMessage response) => response.Content.Headers.ContentEncoding
            .All(value => value.Equals("identity", StringComparison.OrdinalIgnoreCase));

        private static string? StrongETag(HttpResponseMessage response) => response.Headers.ETag is { IsWeak: false, Tag: not "*" } etag ? etag.Tag : null;

        private static ContentRangeHeaderValue CheckRange(HttpResponseMessage response, Piece piece, Representation? expected)
        {
            int status = (int)response.StatusCode;
            if (status is 408 or 429 || status >= 500)
            {
                var header = response.Headers.RetryAfter;
                double? delay = header?.Delta?.TotalMilliseconds ?? (header?.Date - DateTimeOffset.UtcNow)?.TotalMilliseconds;
                double pause = status is 429 or 503 ? Math.Max(status == 429 ? 1000 : 0, delay ?? 0) : 0;
                if (pause > 30000) throw new ProtocolException($"Origin returned HTTP {status} and requested a longer wait. Try again later.");
                throw new TemporaryOriginException(status, pause);
            }
            if (response.StatusCode != HttpStatusCode.PartialContent)
                throw new ProtocolException($"Expected HTTP 206 for the requested range. Received {(int)response.StatusCode}.");
            if (!IsIdentity(response))
                throw new ProtocolException("Origin returned an unexpected content encoding.");
            var range = response.Content.Headers.ContentRange;
            if (range == null || !range.Unit.Equals("bytes", StringComparison.OrdinalIgnoreCase) ||
                range.From != piece.Start || range.To != piece.End || range.Length == null || range.Length <= piece.End ||
                (response.Content.Headers.ContentLength is long length && length != piece.Length))
                throw new ProtocolException("Content-Range or Content-Length does not match the requested bytes.");
            if (expected != null && (expected.Length != range.Length ||
                (expected.ETag != null && expected.ETag != StrongETag(response))))
                throw new ProtocolException("A matching strong ETag and total file size are required on every path.");
            return range;
        }

        private static async Task<ProbeResult> ProbeAsync(Link link, Uri uri, int timeout, Telemetry telemetry,
            bool compatible, bool hasHash, CancellationToken cancel)
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            deadline.CancelAfter(TimeSpan.FromSeconds(timeout));
            var piece = new Piece(0, 0);
            double started = telemetry.ElapsedMs;
            using var response = await SendAsync(link, uri, piece, null, compatible, deadline.Token);
            if (compatible && (response.StatusCode == HttpStatusCode.OK || response.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable ||
                response.StatusCode == HttpStatusCode.PartialContent && (!IsIdentity(response) ||
                    response.Content.Headers.ContentRange is { From: 0, To: 0, Length: null })))
            {
                string reason = !IsIdentity(response) ? "The origin encodes its range responses."
                    : "The origin did not provide a usable byte range with a total file size.";
                telemetry.Emit("probe_fallback", new { link.Adapter.Index, reason });
                return new ProbeResult(null, reason);
            }
            var range = CheckRange(response, piece, null);
            string? validator = StrongETag(response);
            if (validator == null && !(compatible && hasHash))
            {
                const string reason = "The origin provides no strong ETag. Supply a trusted SHA-256 to enable parallel ranges.";
                if (!compatible) throw new ProtocolException(reason);
                telemetry.Emit("probe_fallback", new { link.Adapter.Index, reason });
                return new ProbeResult(null, reason);
            }
            using var body = await response.Content.ReadAsStreamAsync(deadline.Token);
            byte[] probeBytes = new byte[2];
            if (await body.ReadAsync(probeBytes.AsMemory(0, 1), deadline.Token) != 1 ||
                await body.ReadAsync(probeBytes.AsMemory(1, 1), deadline.Token) != 0)
                throw new ProtocolException("Probe did not return exactly one byte.");
            Uri resource = response.RequestMessage?.RequestUri ?? uri;
            var representation = new Representation(range.Length!.Value, validator, resource, FileName(response, resource));
            telemetry.Emit("probe", new { link.Adapter.Index, representation = new { representation.Length, representation.ETag },
                durationMs = telemetry.ElapsedMs - started });
            return new ProbeResult(representation, null);
        }

        private static async Task<Attempt> DownloadPieceAsync(Link link, Uri uri, Piece piece,
            Representation expected, int timeout, SafeFileHandle output, Telemetry telemetry, CancellationToken cancel)
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            TimeSpan idleTimeout = TimeSpan.FromSeconds(timeout);
            deadline.CancelAfter(idleTimeout);
            double started = telemetry.ElapsedMs;
            double? headersMs = null;
            double? firstPayloadMs = null;
            double? lastPayloadMs = null;
            long received = 0;
            byte[]? buffer = null;
            telemetry.Emit("chunk_start", new { link.Adapter.Index, piece.Start, piece.End, attempt = piece.Retries + 1 });
            void Commit(long length, bool prefix)
            {
                Interlocked.Add(ref link.Committed, length);
                Interlocked.Increment(ref link.Chunks);
                telemetry.Emit("chunk_complete", new
                {
                    link.Adapter.Index, piece.Start, End = piece.Start + length - 1, bytes = length, headersMs,
                    startedMs = started, firstPayloadMs, finishedMs = lastPayloadMs,
                    durationMs = lastPayloadMs - started, recoveredPrefix = prefix
                });
            }
            try
            {
                // All chunks use the exact resource reached by the probe. Validators are scoped to that resource.
                using var response = await SendAsync(link, uri, piece, expected.ETag, false, deadline.Token);
                headersMs = telemetry.ElapsedMs - started;
                CheckRange(response, piece, expected);
                using var body = await response.Content.ReadAsStreamAsync(deadline.Token);
                buffer = ArrayPool<byte>.Shared.Rent(64 * 1024);
                while (received < piece.Length)
                {
                    deadline.CancelAfter(idleTimeout);
                    int count = await body.ReadAsync(buffer.AsMemory(0, (int)Math.Min(64 * 1024, piece.Length - received)), deadline.Token);
                    if (count == 0) throw new IOException("Response ended before the full range arrived.");
                    firstPayloadMs ??= telemetry.ElapsedMs;
                    Interlocked.Add(ref link.Received, count);
                    deadline.CancelAfter(Timeout.InfiniteTimeSpan);
                    try { await RandomAccess.WriteAsync(output, buffer.AsMemory(0, count), piece.Start + received, cancel); }
                    catch (IOException error) { throw new DestinationException(error); }
                    received += count;
                    lastPayloadMs = telemetry.ElapsedMs;
                }
                deadline.CancelAfter(idleTimeout);
                if (await body.ReadAsync(buffer.AsMemory(0, 1), deadline.Token) != 0)
                    throw new ProtocolException("Response contained bytes beyond its declared range.");
                double measured = received * 1000.0 / Math.Max(1, telemetry.ElapsedMs - started);
                link.BytesPerSecond = link.BytesPerSecond == 0 ? measured : 0.65 * link.BytesPerSecond + 0.35 * measured;
                Commit(received, false);
                return new Attempt(true, false, null);
            }
            catch (Exception error) when (!cancel.IsCancellationRequested &&
                (error is HttpRequestException || error is IOException || error is OperationCanceledException))
            {
                Interlocked.Increment(ref link.Failures);
                bool fatal = error is ProtocolException || error is DestinationException;
                long preserved = !fatal && received < piece.Length ? received : 0;
                if (preserved != 0) Commit(preserved, true);
                string message = error is OperationCanceledException ? "The range stopped making progress before the timeout." : error.Message;
                telemetry.Emit("chunk_failure", new
                {
                    link.Adapter.Index, piece.Start, piece.End, bytesWritten = received, headersMs,
                    preservedBytes = preserved, durationMs = telemetry.ElapsedMs - started, error = message
                });
                return new Attempt(false, fatal, message, preserved, (error as TemporaryOriginException)?.PauseMs ?? 0);
            }
            finally { if (buffer != null) ArrayPool<byte>.Shared.Return(buffer); }
        }

        private static void Sample(Link[] links, Telemetry telemetry, double seconds)
        {
            var display = new List<string>();
            foreach (Link link in links)
            {
                long received = Interlocked.Read(ref link.Received);
                long committed = Interlocked.Read(ref link.Committed);
                double mbps = (received - link.PreviousReceived) * 8 / (seconds * 1_000_000);
                link.PreviousReceived = received;
                var (rx, tx) = link.AdapterBytes();
                telemetry.Emit("sample", new
                {
                    link.Adapter.Index, receivedBytes = received, committedBytes = committed,
                    intervalSeconds = seconds, payloadMbps = mbps, adapterRxBytes = rx, adapterTxBytes = tx,
                    adapterRxDelta = CounterDelta(rx, link.AdapterRxStart), adapterTxDelta = CounterDelta(tx, link.AdapterTxStart)
                });
                display.Add(FormattableString.Invariant($"{link.Adapter.Name}: {mbps:F2} Mbps ({committed:N0} completed bytes)"));
            }
            Console.WriteLine(string.Join(" | ", display));
        }

        private static long? CounterDelta(long? current, long? initial) => current >= initial ? current - initial : null;

        private static async Task MonitorAsync(Link[] links, Telemetry telemetry, CancellationToken stop)
        {
            double previous = telemetry.ElapsedMs;
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
            while (await timer.WaitForNextTickAsync(stop))
            {
                double now = telemetry.ElapsedMs;
                Sample(links, telemetry, (now - previous) / 1000);
                previous = now;
            }
        }

        private static async Task TransferAsync(Link[] links, Uri uri, Representation representation,
            int chunkBytes, int timeout, SafeFileHandle output, Telemetry telemetry, bool adaptive, CancellationToken cancel)
        {
            using var inFlight = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            long offset = 0;
            var retryQueue = new Queue<Piece>();
            var outstanding = new Dictionary<Task<Attempt>, (Link Link, Piece Piece)>();
            double originReadyAt = 0;
            bool WorkRemains() => retryQueue.Count > 0 || offset < representation.Length;
            bool HasRequest(Link link) => outstanding.Values.Any(work => work.Link == link);
            void Assign(Link link)
            {
                Piece piece;
                if (retryQueue.Count > 0) piece = retryQueue.Dequeue();
                else
                {
                    int floor = Math.Min(chunkBytes, 128 * 1024);
                    long target = !adaptive ? chunkBytes
                        : link.BytesPerSecond > 0 ? (long)Math.Clamp(link.BytesPerSecond * 0.70, floor, Math.Max(chunkBytes, 16 * 1024 * 1024))
                        : Math.Min(chunkBytes, 256 * 1024);
                    // Leave enough work for an idle or still-finishing peer near the end of the file.
                    long remaining = representation.Length - offset;
                    if (adaptive && links.Count(candidate => !candidate.Retired) > 1)
                        target = Math.Min(target, Math.Max(floor, remaining / 2 + remaining % 2));
                    long count = Math.Min(remaining, target);
                    piece = new Piece(offset, offset + count - 1);
                    offset += count;
                }
                outstanding.Add(DownloadPieceAsync(link, uri, piece, representation, timeout, output, telemetry, inFlight.Token), (link, piece));
            }

            string? fatal = null;
            try
            {
                while (true)
                {
                    cancel.ThrowIfCancellationRequested();
                    double now = telemetry.ElapsedMs;
                    foreach (Link candidate in links.Where(item => !item.Retired && !HasRequest(item) && item.ReadyAtMs <= now && originReadyAt <= now))
                    {
                        if (!WorkRemains()) break;
                        Assign(candidate);
                    }
                    double waiting = WorkRemains() ? links.Where(link => !link.Retired && !HasRequest(link))
                        .Select(link => Math.Max(link.ReadyAtMs, originReadyAt)).DefaultIfEmpty(double.PositiveInfinity).Min() : double.PositiveInfinity;
                    if (outstanding.Count == 0 && double.IsPositiveInfinity(waiting)) break;
                    Task<Attempt> finished;
                    if (double.IsPositiveInfinity(waiting)) finished = await Task.WhenAny(outstanding.Keys);
                    else
                    {
                        using var wake = CancellationTokenSource.CreateLinkedTokenSource(cancel);
                        var timer = Task.Delay(TimeSpan.FromMilliseconds(Math.Max(1, waiting - telemetry.ElapsedMs)), wake.Token);
                        var completed = await Task.WhenAny(outstanding.Keys.Cast<Task>().Append(timer));
                        if (completed == timer) continue;
                        wake.Cancel();
                        finished = (Task<Attempt>)completed;
                    }
                    var (link, piece) = outstanding[finished];
                    outstanding.Remove(finished);
                    Attempt outcome = await finished;
                    if (outcome.Fatal)
                    {
                        fatal = outcome.Error;
                        break;
                    }
                    if (outcome.Success)
                    {
                        link.ConsecutiveFailures = 0;
                        link.ReadyAtMs = 0;
                    }
                    else
                    {
                        if (piece.Retries >= 5)
                        {
                            fatal = $"Retry limit reached near byte {piece.Start + outcome.Preserved}: {outcome.Error}";
                            break;
                        }
                        var pending = new Piece(piece.Start + outcome.Preserved, piece.End, piece.Retries + 1);
                        retryQueue.Enqueue(pending);
                        telemetry.Emit("range_retry_queued", new
                        {
                            link.Adapter.Index, pending.Start, pending.End, pending.Retries, preservedBytes = outcome.Preserved
                        });
                        link.ConsecutiveFailures++;
                        if (outcome.OriginPauseMs > 0)
                        {
                            originReadyAt = Math.Max(originReadyAt, telemetry.ElapsedMs + outcome.OriginPauseMs);
                            telemetry.Emit("origin_backoff", new { link.Adapter.Index, waitMs = outcome.OriginPauseMs });
                        }
                        if (link.ConsecutiveFailures >= 3)
                        {
                            link.Retired = true;
                            telemetry.Emit("path_retired", new { link.Adapter.Index, pending.Start, pending.End, outcome.Error });
                        }
                        else
                        {
                            int waitMs = 250 * link.ConsecutiveFailures;
                            link.ReadyAtMs = telemetry.ElapsedMs + waitMs;
                            telemetry.Emit("path_cooldown", new { link.Adapter.Index, waitMs, link.ConsecutiveFailures });
                        }
                    }
                }
            }
            finally
            {
                // Drain outstanding writes before disposing the output file, including on fatal errors.
                if (outstanding.Count > 0)
                {
                    inFlight.Cancel();
                    try { await Task.WhenAll(outstanding.Keys); }
                    catch (Exception) { /* Preserve the original transfer failure. */ }
                }
            }
            cancel.ThrowIfCancellationRequested();
            if (fatal != null) throw new ProtocolException(fatal);
            if (offset != representation.Length || retryQueue.Count > 0)
                throw new IOException("No functioning path remains for the outstanding byte ranges.");
        }

        private static async Task<(long Length, string Name)> StreamAsync(Link link, Uri uri, int timeout,
            FileStream output, Telemetry telemetry, CancellationToken cancel)
        {
            using var idle = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            TimeSpan timeoutPeriod = TimeSpan.FromSeconds(timeout);
            idle.CancelAfter(timeoutPeriod);
            using var response = await SendAsync(link, uri, null, null, true, idle.Token);
            if (response.StatusCode == HttpStatusCode.NoContent)
                throw new ProtocolException("The URL has no downloadable response body (HTTP 204).");
            if (response.StatusCode != HttpStatusCode.OK)
                throw new ProtocolException($"The file URL returned HTTP {(int)response.StatusCode} for a full download.");

            long? expectedLength = IsIdentity(response) ? response.Content.Headers.ContentLength : null;
            long total = 0;
            double startedMs = telemetry.ElapsedMs;
            double? firstPayloadMs = null;
            telemetry.Emit("stream_start", new { link.Adapter.Index, length = expectedLength, contentType = response.Content.Headers.ContentType?.MediaType });
            using Stream raw = await response.Content.ReadAsStreamAsync(idle.Token);
            Stream stream = raw;
            try
            {
                foreach (string coding in response.Content.Headers.ContentEncoding.Reverse())
                {
                    stream = coding.ToLowerInvariant() switch
                    {
                        "gzip" => new GZipStream(stream, CompressionMode.Decompress),
                        "br" => new BrotliStream(stream, CompressionMode.Decompress),
                        "deflate" => new ZLibStream(stream, CompressionMode.Decompress),
                        "identity" => stream,
                        _ => throw new ProtocolException($"The file URL uses unsupported HTTP content encoding: {coding}.")
                    };
                }
                byte[] buffer = new byte[64 * 1024];
                while (true)
                {
                    idle.CancelAfter(timeoutPeriod);
                    int count = await stream.ReadAsync(buffer.AsMemory(), idle.Token);
                    if (count == 0) break;
                    firstPayloadMs ??= telemetry.ElapsedMs;
                    await output.WriteAsync(buffer.AsMemory(0, count), idle.Token);
                    total += count;
                    Interlocked.Add(ref link.Received, count);
                }
            }
            finally { if (stream != raw) stream.Dispose(); }
            if (expectedLength is long length && length != total)
                throw new ProtocolException("The full response length differs from its Content-Length.");
            link.Committed = total;
            if (total > 0)
            {
                link.Chunks = 1;
                telemetry.Emit("chunk_complete", new
                {
                    link.Adapter.Index, Start = 0L, End = total - 1, bytes = total, startedMs,
                    firstPayloadMs, finishedMs = telemetry.ElapsedMs, durationMs = telemetry.ElapsedMs - startedMs
                });
            }
            return (total, FileName(response, response.RequestMessage?.RequestUri ?? uri));
        }

        private static async Task WatchCancelAsync(string signalPath, CancellationTokenSource cancel, CancellationToken stop)
        {
            using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(200));
            try
            {
                do
                {
                    if (File.Exists(signalPath)) { cancel.Cancel(); return; }
                } while (await timer.WaitForNextTickAsync(stop));
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        }

        public static async Task RunAsync(Uri uri, string[] sourceIps, string outputPath, string telemetryPath,
            string expectedSha, int chunkBytes, int timeout, bool allowNonWifi, bool fixture, string? cancelSignal = null,
            bool compatible = false)
        {
            using var cancel = new CancellationTokenSource();
            using var stopWatcher = new CancellationTokenSource();
            var watcher = string.IsNullOrEmpty(cancelSignal) ? Task.CompletedTask : WatchCancelAsync(cancelSignal, cancel, stopWatcher.Token);
            try { await RunCoreAsync(uri, sourceIps, outputPath, telemetryPath, expectedSha, chunkBytes, timeout, allowNonWifi, fixture, compatible, cancel.Token); }
            finally { stopWatcher.Cancel(); await watcher; }
        }

        private static async Task RunCoreAsync(Uri uri, string[] sourceIps, string outputPath, string telemetryPath,
            string expectedSha, int chunkBytes, int timeout, bool allowNonWifi, bool fixture, bool compatible, CancellationToken cancel)
        {
            if (!IsHttpUri(uri))
                throw new ArgumentException("Use a direct HTTP(S) URL without embedded credentials.");
            bool hasHash = !string.IsNullOrWhiteSpace(expectedSha);
            if ((!compatible || hasHash) && (expectedSha.Length != 64 || !expectedSha.All(Uri.IsHexDigit)))
                throw new ArgumentException("SHA-256 must be 64 hexadecimal characters from a trusted source.");
            if (sourceIps.Length < 1 || sourceIps.Length > 2 || sourceIps.Distinct().Count() != sourceIps.Length)
                throw new ArgumentException("Specify one or two distinct IPv4 source addresses.");
            if (fixture && (!IPAddress.TryParse(uri.Host, out var fixtureHost) || !IPAddress.IsLoopback(fixtureHost)))
                throw new ArgumentException("Fixture mode requires a numeric loopback server address.");
            if (File.Exists(outputPath) || File.Exists(telemetryPath) || outputPath.Equals(telemetryPath, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Choose new and distinct output and telemetry paths.");

            var available = Discover().ToArray();
            var selected = sourceIps.Select((source, i) =>
            {
                if (fixture)
                {
                    if (!IPAddress.TryParse(source, out var ip) || ip.AddressFamily != AddressFamily.InterNetwork ||
                        !IPAddress.IsLoopback(ip) || ip.ToString() != source)
                        throw new ArgumentException("Fixture source addresses must be distinct canonical loopback IPv4 addresses.");
                    return (Adapter: new Adapter($"Fixture {i + 1}", "LoopbackFixture", -(i + 1), source), Network: (NetworkInterface?)null);
                }
                var match = available.SingleOrDefault(item => item.Adapter.IPv4 == source);
                if (match.Adapter == null) throw new ArgumentException($"No active adapter owns {source}.");
                if (!allowNonWifi && match.Adapter.Type != nameof(NetworkInterfaceType.Wireless80211))
                    throw new ArgumentException($"{match.Adapter.Name} is not a Wi-Fi adapter. Use -AllowNonWifi for a wired/tethered pilot.");
                return (match.Adapter, Network: (NetworkInterface?)match.Network);
            }).ToArray();
            if (selected.Select(item => item.Adapter.Index).Distinct().Count() != selected.Length)
                throw new ArgumentException("Two IPv4 addresses on the same adapter do not form two paths.");

            Directory.CreateDirectory(Path.GetDirectoryName(outputPath)!);
            Directory.CreateDirectory(Path.GetDirectoryName(telemetryPath)!);
            using var telemetry = new Telemetry(telemetryPath);
            Link[] links = selected.Select(item => new Link(item.Adapter, item.Network, telemetry)).ToArray();
            string partial = outputPath + ".part-" + Guid.NewGuid().ToString("N");
            bool ownsPartial = false;
            var runClock = Stopwatch.StartNew();
            try
            {
                telemetry.Emit("run_start", new
                {
                    origin = uri.GetLeftPart(UriPartial.Authority), mode = fixture ? "loopback_fixture" : "windows_pinned_ipv4",
                    adapters = links.Select(l => l.Adapter).ToArray(), chunkBytes, timeout, expectedSha256 = expectedSha
                });
                cancel.ThrowIfCancellationRequested();
                async Task<ProbeResult> ProbeLink(Link link)
                {
                    int probeSeconds = compatible && links.Length == 2 ? Math.Min(timeout, 12) : timeout;
                    try { return await ProbeAsync(link, uri, probeSeconds, telemetry, compatible, hasHash, cancel); }
                    catch (Exception error) when (compatible && !cancel.IsCancellationRequested &&
                        (error is HttpRequestException || error is OperationCanceledException))
                    {
                        string reason = $"{link.Adapter.Name} could not reach the file during the range check.";
                        telemetry.Emit("probe_unreachable", new { link.Adapter.Index, reason, error = error.Message });
                        return new ProbeResult(null, reason, false, (error as TemporaryOriginException)?.PauseMs ?? 0);
                    }
                }
                var probes = await Task.WhenAll(links.Select(ProbeLink));
                var representation = probes.FirstOrDefault(probe => probe.File != null)?.File;
                string? fallback = probes.FirstOrDefault(probe => probe.File == null)?.Fallback;
                bool oneReachableRangePath = representation != null && probes.Any(probe => !probe.Reachable) &&
                    probes.All(probe => probe.File != null || !probe.Reachable);
                if (representation != null && probes.Any(probe => probe.File is Representation item &&
                    (item.Length != representation.Length || item.ETag != representation.ETag || item.Resource != representation.Resource)))
                {
                    const string reason = "Selected paths returned different file representations.";
                    if (!compatible) throw new ProtocolException(reason);
                    fallback = reason;
                }
                if (!oneReachableRangePath && links.Length == 2 && representation?.Length < 2)
                {
                    if (!compatible) throw new ArgumentException("A two-path transfer needs a file with at least two bytes.");
                    fallback = "The file is too small to split between two links.";
                }
                if (!oneReachableRangePath && links.Length == 2 && representation != null && representation.Length <= chunkBytes)
                    chunkBytes = (int)(representation.Length / 2 + representation.Length % 2);
                bool useStream = fallback != null && !oneReachableRangePath;
                if (oneReachableRangePath)
                {
                    for (int i = 0; i < probes.Length; i++) links[i].Retired = probes[i].File == null;
                }
                int streamIndex = Array.FindIndex(probes, probe => probe.File != null);
                if (useStream && streamIndex < 0) streamIndex = Array.FindIndex(probes, probe => probe.Reachable);
                if (useStream && streamIndex < 0)
                    throw new IOException("No selected path could reach the file. See the link checks in the telemetry.");
                double pause = probes.Max(probe => probe.OriginPauseMs);
                if (pause > 0)
                {
                    telemetry.Emit("origin_backoff", new { waitMs = pause });
                    await Task.Delay(TimeSpan.FromMilliseconds(pause), cancel);
                }
                string transport = useStream ? "single_stream" : links.Length == 2 && !oneReachableRangePath ? "parallel_ranges" : "single_range";
                telemetry.Emit("transfer_plan", new { transport, reason = fallback, hashProvided = hasHash });
                foreach (Link link in links) (link.AdapterRxStart, link.AdapterTxStart) = link.AdapterBytes();
                double transferSeconds;
                long fileLength;
                string fileName;
                string digest;
                (long? Rx, long? Tx)[] transferEndCounters;
                using (var file = new FileStream(partial, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.Asynchronous))
                {
                    ownsPartial = true;
                    using var stop = new CancellationTokenSource();
                    var transferClock = Stopwatch.StartNew();
                    var monitor = MonitorAsync(links, telemetry, stop.Token);
                    try
                    {
                        if (useStream)
                        {
                            (fileLength, fileName) = await StreamAsync(links[streamIndex], uri, timeout, file, telemetry, cancel);
                        }
                        else
                        {
                            var ranges = representation!;
                            file.SetLength(ranges.Length);
                            await TransferAsync(links, ranges.Resource, ranges, chunkBytes, timeout, file.SafeFileHandle, telemetry, compatible, cancel);
                            fileLength = ranges.Length;
                            fileName = ranges.FileName;
                        }
                    }
                    finally
                    {
                        transferSeconds = transferClock.Elapsed.TotalSeconds;
                        transferEndCounters = links.Select(link => link.AdapterBytes()).ToArray();
                        stop.Cancel();
                        try { await monitor; }
                        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
                    }

                    if (links.Sum(link => link.Committed) != fileLength)
                        throw new IOException("Committed range sizes do not add up to the expected file size.");
                    telemetry.Emit("verification_start", new { bytes = fileLength, hashProvided = hasHash });
                    file.Position = 0;
                    digest = Convert.ToHexString(await SHA256.HashDataAsync(file, cancel)).ToLowerInvariant();
                    if (hasHash && !digest.Equals(expectedSha, StringComparison.OrdinalIgnoreCase))
                        throw new IOException($"SHA-256 mismatch. Received {digest}.");
                }
                cancel.ThrowIfCancellationRequested();
                File.Move(partial, outputPath);
                ownsPartial = false;
                var paths = links.Select((link, i) =>
                {
                    var (rx, tx) = transferEndCounters[i];
                    return new
                    {
                        link.Adapter.Index, link.Adapter.Name, link.Adapter.IPv4, receivedBytes = link.Received,
                        committedBytes = link.Committed, chunks = link.Chunks, failures = link.Failures,
                        averageMbps = link.Committed * 8.0 / (transferSeconds * 1_000_000),
                        adapterRxDelta = CounterDelta(rx, link.AdapterRxStart), adapterTxDelta = CounterDelta(tx, link.AdapterTxStart)
                    };
                }).ToArray();
                var summary = new
                {
                    outputPath, fileName, bytes = fileLength, sha256 = digest, hashVerified = hasHash,
                    transport, fallbackReason = fallback, transferSeconds,
                    goodputMbps = fileLength * 8.0 / (transferSeconds * 1_000_000),
                    wallSeconds = runClock.Elapsed.TotalSeconds, paths,
                    allSelectedPathsContributed = paths.All(path => path.committedBytes > 0), fixture
                };
                telemetry.Emit("run_complete", summary);
                Console.WriteLine(JsonSerializer.Serialize(summary, new JsonSerializerOptions { WriteIndented = true }));
            }
            catch (OperationCanceledException) when (cancel.IsCancellationRequested)
            {
                telemetry.Emit("run_cancelled", new { committedBytes = links.Sum(link => link.Committed) });
                throw;
            }
            catch (Exception error)
            {
                telemetry.Emit("run_failed", new { error = error.Message });
                throw;
            }
            finally
            {
                foreach (Link link in links) link.Dispose();
                if (ownsPartial) File.Delete(partial);
            }
        }
    }
}
