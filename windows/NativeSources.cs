using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal sealed class NativeSourceTicket
{
    public string token { get; set; }
    public string epoch { get; set; }
    public string path { get; set; }
    public string ownerId { get; set; }
    public string documentOwner { get; set; }
    internal IDisposable RecoveryExpiry;
}

// Metadata only. This table does not grant read access, prove file identity or
// enable replacement. Native pending/adopted references have separate ownership
// from frontend restore snapshots and cannot be erased by an older snapshot.
internal sealed class NativeSourceCatalog
{
    internal const int MaxOwners = 4096, MaxPaths = 8192, MaxUnknown = 8192, MaxPending = 128, MaxFrame = 4 * 1024 * 1024;
    internal readonly string SessionId;
    private readonly SemaphoreSlim order = new SemaphoreSlim(1, 1);
    private readonly Dictionary<string, NativeSourceTicket> pending = new Dictionary<string, NativeSourceTicket>(StringComparer.Ordinal);
    private readonly Dictionary<string, Dictionary<string, NativeSourceTicket>> adopted = new Dictionary<string, Dictionary<string, NativeSourceTicket>>(StringComparer.Ordinal);
    private Dictionary<string, SourceOwner> manifest = new Dictionary<string, SourceOwner>(StringComparer.Ordinal);
    private string epoch = Guid.NewGuid().ToString("N");
    private int sequence, revision;
    private bool restored, manifestComplete, closing;
    private sealed class SourceOwner { internal string Id; internal string[] Paths, Unknown; }
    private sealed class SourceClaim { internal string Token, Epoch, ReservationOwner; }
    internal NativeSourceCatalog(string session) { SessionId = session; }

    // Only background callers enter the synchronous final I/O gate. No picker,
    // generation, frontend callback or await may run inside this delegate.
    internal T Final<T>(Func<T> action) { order.Wait(); try { return action(); } finally { order.Release(); } }
    internal Task<NativeSourceTicket> Reserve(string path)
    {
        string locator = Locator(path);
        return Task.Run(() => Final(() => {
            if (closing) throw Error("source-closing");
            return ReserveInside(locator, null);
        }));
    }
    internal Task<NativeSourceTicket> ReserveForOwner(string path, string frontendEpoch, string documentOwner)
    {
        return ReserveBound(path, frontendEpoch, documentOwner, null);
    }
    // A restart lookup has already verified the original write. The frontend
    // may stop waiting for that lookup, losing the token needed to settle it.
    // Never expire a reservation held by a live writer or an ordinary read.
    internal Task<NativeSourceTicket> ReserveForRecovery(string path, string frontendEpoch, string documentOwner, Func<int, Action, IDisposable> schedule = null)
    {
        return ReserveBound(path, frontendEpoch, documentOwner, schedule ?? ScheduleExpiry);
    }
    private static IDisposable ScheduleExpiry(int milliseconds, Action expire)
    {
        return new Timer(_ => expire(), null, milliseconds, Timeout.Infinite);
    }
    private Task<NativeSourceTicket> ReserveBound(string path, string frontendEpoch, string documentOwner, Func<int, Action, IDisposable> schedule)
    {
        string locator = Locator(path);
        string expected = Text(new Dictionary<string, object> { { "epoch", frontendEpoch } }, "epoch", 128);
        string owner = Text(new Dictionary<string, object> { { "owner", documentOwner } }, "owner", 128);
        return Task.Run(() => Final(() => {
            if (closing) throw Error("source-closing");
            if (expected != epoch) throw Error("source-epoch");
            var ticket = ReserveInside(locator, owner);
            if (schedule != null) {
                try { ticket.RecoveryExpiry = schedule(30000, () => Final(() => RemovePending(ticket))); }
                catch { RemovePending(ticket); throw; }
            }
            return ticket;
        }));
    }
    // Called inside Final. A callback queued before disposal must not touch
    // an adopted claim or a different lookup for the same owner and path.
    private bool RemovePending(NativeSourceTicket ticket)
    {
        NativeSourceTicket current;
        if (!pending.TryGetValue(ticket.token, out current) || !Object.ReferenceEquals(current, ticket)) return false;
        pending.Remove(ticket.token);
        if (ticket.RecoveryExpiry != null) {
            ticket.RecoveryExpiry.Dispose();
            ticket.RecoveryExpiry = null;
        }
        revision++;
        return true;
    }
    private NativeSourceTicket ReserveInside(string locator, string documentOwner)
    {
        if (pending.Count >= MaxPending || pending.Count + adopted.Sum(pair => pair.Value.Count) >= MaxPaths) throw Error("source-limit");
        string token = Guid.NewGuid().ToString("N");
        var ticket = new NativeSourceTicket { token = token, epoch = epoch, path = locator, ownerId = "native-open-" + token, documentOwner = documentOwner };
        pending.Add(ticket.token, ticket); revision++; return ticket;
    }
    internal Task RejectFailed(NativeSourceTicket ticket)
    {
        return Task.Run(() => Final(() => {
            NativeSourceTicket current;
            if (ticket != null && pending.TryGetValue(ticket.token, out current) && current.epoch == ticket.epoch && current.path == ticket.path && current.ownerId == ticket.ownerId && current.documentOwner == ticket.documentOwner) RemovePending(current);
            return true;
        }));
    }
    internal Task Pause(bool value) { return Task.Run(() => Final(() => { closing = value; return true; })); }
    internal Task<object> Status() { return Task.Run(() => Final(() => State())); }
    private object State()
    {
        return new { protocol = 1, hostSessionId = SessionId, frontendEpoch = epoch, acceptedSequence = sequence, revision = revision,
            restored = restored, manifestComplete = manifestComplete, catalogComplete = false, replacementReady = false,
            ownerCount = manifest.Count, pathCount = manifest.Sum(pair => pair.Value.Paths.Length), unknownCount = manifest.Sum(pair => pair.Value.Unknown.Length),
            pendingCount = pending.Count, adoptedCount = adopted.Sum(pair => pair.Value.Count),
            gaps = new[] { "remaining-native-routes", "asset-inventory", "live-manifest-handoff", "physical-identity-and-leases" } };
    }
    // Used by native protection/tests, never grants any frontend file capability.
    internal string[] KnownPaths() { return Final(() => manifest.Values.SelectMany(owner => owner.Paths).Concat(pending.Values.Select(item => item.path)).Concat(adopted.Values.SelectMany(owner => owner.Values.Select(item => item.path))).Distinct(StringComparer.OrdinalIgnoreCase).ToArray()); }

    internal sealed class Frame
    {
        internal readonly Dictionary<string,object> Request;
        internal readonly bool InvalidSize;
        internal Frame(string wire) {
            InvalidSize = wire == null || wire.Length > MaxFrame;
            if (InvalidSize) return;
            try {
                Request = new JavaScriptSerializer { MaxJsonLength = MaxFrame }.DeserializeObject(wire) as Dictionary<string,object>;
            } catch (ArgumentException) { }
            catch (InvalidOperationException) { }
        }
    }
    internal Task<object> Handle(string wire) { return Task.Run(() => HandleOnWorker(new Frame(wire))); }
    internal Task<object> HandleDecoded(Frame frame)
    {
        // Restore validation can visit the entire owner/path list. Keep that
        // work off the window thread and outside the serialized commit gate.
        return Task.Run(() => HandleOnWorker(frame));
    }
    private object HandleOnWorker(Frame frame)
    {
        string requestId = "", operation = "";
        try {
            if (frame.InvalidSize) throw Error("source-frame-limit");
            var request = Dict(frame.Request);
            requestId = Text(request, "requestId", 128); operation = Text(request, "operation", 32);
            if (Integer(request, "protocol") != 1) throw Error("source-protocol");
            string[] fields;
            switch (operation) {
                case "capabilities": fields = new string[0]; break;
                case "begin-restore": fields = new[] { "expectedEpoch", "frontendEpoch" }; break;
                case "sync": fields = new[] { "frontendEpoch", "sequence", "owners", "complete" }; break;
                case "settle": fields = new[] { "frontendEpoch", "token", "ticketEpoch", "reservationOwner", "ownerId", "decision" }; break;
                case "claims": fields = new[] { "frontendEpoch", "sequence", "ownerId" }; break;
                case "handoff": fields = new[] { "frontendEpoch", "sequence", "ownerId", "claims" }; break;
                case "status": fields = new[] { "frontendEpoch" }; break;
                default: throw Error("source-operation");
            }
            Keys(request, new[] { "protocol", "requestId", "operation" }.Concat(operation == "capabilities" ? new string[0] : new[] { "hostSessionId" }).Concat(fields).ToArray());
            if (operation != "capabilities" && Text(request, "hostSessionId", 128) != SessionId) throw Error("source-session");
            // Validate the whole candidate before replacing any reference table.
            Dictionary<string, SourceOwner> candidate = operation == "sync" ? Owners(request) : null;
            SourceClaim[] handoff = operation == "handoff" ? Claims(request) : null;
            object result = Final(() => {
                if (operation == "capabilities") return State();
                if (operation == "begin-restore") {
                    if (closing) throw Error("source-closing");
                    string expected = Text(request, "expectedEpoch", 128), next = Text(request, "frontendEpoch", 128);
                    if (expected != epoch || next == epoch) throw Error("source-epoch");
                    epoch = next; sequence = 0; restored = false; manifestComplete = false; revision++;
                } else {
                    if (Text(request, "frontendEpoch", 128) != epoch) throw Error("source-epoch");
                    if (operation == "sync") {
                        if (closing) throw Error("source-closing");
                        int next = Integer(request, "sequence"); if (next <= sequence) throw Error("source-sequence");
                        manifest = candidate; sequence = next; restored = true; manifestComplete = (bool)request["complete"]; revision++;
                    } else if (operation == "settle") {
                        string token = Text(request, "token", 128), ticketEpoch = Text(request, "ticketEpoch", 128), ownerId = Text(request, "ownerId", 128), decision = Text(request, "decision", 16);
                        if (decision != "adopt" && decision != "reject") throw Error("source-decision");
                        NativeSourceTicket ticket;
                        if (!pending.TryGetValue(token, out ticket) || ticket.epoch != ticketEpoch || ticket.ownerId != Text(request, "reservationOwner", 128)) throw Error("source-token");
                        if (ticket.documentOwner != null ? ownerId != ticket.documentOwner : decision == "reject" && ownerId != ticket.ownerId) throw Error("source-owner");
                        if (decision == "adopt") {
                            Dictionary<string, NativeSourceTicket> owner;
                            if (!adopted.TryGetValue(ownerId, out owner)) {
                                if (adopted.Count >= MaxOwners) throw Error("source-limit");
                                owner = new Dictionary<string, NativeSourceTicket>(StringComparer.Ordinal); adopted.Add(ownerId, owner);
                            }
                            owner.Add(token, ticket);
                        }
                        RemovePending(ticket);
                    } else if (operation == "claims" || operation == "handoff") {
                        if (!restored || sequence == 0) throw Error("source-restore-required");
                        if (Integer(request, "sequence") != sequence) throw Error("source-sequence");
                        string ownerId = Text(request, "ownerId", 128);
                        Dictionary<string, NativeSourceTicket> owner;
                        SourceOwner snapshot;
                        adopted.TryGetValue(ownerId, out owner); manifest.TryGetValue(ownerId, out snapshot);
                        if (operation == "claims") {
                            NativeSourceTicket[] all = owner == null ? new NativeSourceTicket[0] : owner.Values.OrderBy(item => item.token, StringComparer.Ordinal).ToArray();
                            NativeSourceTicket[] eligible = all.Where(item => Covers(snapshot, item.path)).ToArray();
                            return new { state = State(), claims = eligible.Take(32).Select(item => new { token = item.token, epoch = item.epoch, ownerId = item.ownerId, path = item.path }).ToArray(), remainingCount = all.Length, blockedCount = all.Length - eligible.Length };
                        }
                        // Validate every exact native reference and its current manifest
                        // coverage before removing any item. Pending is never involved.
                        foreach (SourceClaim claim in handoff) {
                            NativeSourceTicket ticket;
                            if (owner == null || !owner.TryGetValue(claim.Token, out ticket) || ticket.epoch != claim.Epoch || ticket.ownerId != claim.ReservationOwner || !Covers(snapshot, ticket.path)) throw Error("source-handoff-conflict");
                        }
                        foreach (SourceClaim claim in handoff) owner.Remove(claim.Token);
                        if (owner.Count == 0) adopted.Remove(ownerId);
                        revision++;
                    }
                }
                return State();
            });
            return new { type = "source-result", protocol = 1, requestId = requestId, operation = operation, hostSessionId = SessionId, ok = true, result = result, error = (object)null };
        } catch (Exception error) {
            var failure = error as DocumentFileError;
            return new { type = "source-result", protocol = 1, requestId = requestId, operation = operation, hostSessionId = SessionId, ok = false, result = (object)null, error = new { code = failure == null ? "source-invalid-request" : failure.Code } };
        }
    }
    private static bool Covers(SourceOwner owner, string path) { return owner != null && owner.Paths.Contains(path, StringComparer.OrdinalIgnoreCase); }
    private static SourceClaim[] Claims(Dictionary<string, object> request)
    {
        var entries = request["claims"] as object[];
        if (entries == null || entries.Length < 1 || entries.Length > 32) throw Error("source-limit");
        var tokens = new HashSet<string>(StringComparer.Ordinal); var claims = new List<SourceClaim>();
        foreach (object item in entries) {
            var entry = Dict(item); Keys(entry, new[] { "token", "epoch", "ownerId" });
            string token = Text(entry, "token", 128);
            if (!tokens.Add(token)) throw Error("source-invalid-request");
            claims.Add(new SourceClaim { Token = token, Epoch = Text(entry, "epoch", 128), ReservationOwner = Text(entry, "ownerId", 128) });
        }
        return claims.ToArray();
    }
    private static Dictionary<string, SourceOwner> Owners(Dictionary<string, object> request)
    {
        if (!(request["complete"] is bool)) throw Error("source-invalid-request");
        object[] items = request["owners"] as object[]; if (items == null || items.Length > MaxOwners) throw Error("source-limit");
        var owners = new Dictionary<string, SourceOwner>(StringComparer.Ordinal); int paths = 0, unknown = 0;
        foreach (object item in items) {
            var owner = Dict(item); Keys(owner, new[] { "ownerId", "paths", "unknown" });
            string id = Text(owner, "ownerId", 128);
            var references = owner["paths"] as object[]; var reasons = owner["unknown"] as object[];
            if (references == null || reasons == null || (paths += references.Length) > MaxPaths || (unknown += reasons.Length) > MaxUnknown || owners.ContainsKey(id)) throw Error("source-limit");
            var refs = new HashSet<string>(StringComparer.Ordinal); var locators = new List<string>();
            foreach (object reference in references) {
                var entry = Dict(reference); Keys(entry, new[] { "ref", "kind", "path" });
                if (!refs.Add(Text(entry, "ref", 256))) throw Error("source-invalid-request");
                string kind = Text(entry, "kind", 16); if (kind != "document" && kind != "original" && kind != "asset") throw Error("source-invalid-request");
                locators.Add(Locator(Text(entry, "path", 32767)));
            }
            string[] missing = reasons.Select(reason => Text(new Dictionary<string, object> { { "reason", reason } }, "reason", 256)).ToArray();
            if ((bool)request["complete"] && missing.Length != 0) throw Error("source-invalid-request");
            owners.Add(id, new SourceOwner { Id = id, Paths = locators.ToArray(), Unknown = missing });
        }
        return owners;
    }
    private static string Locator(string path)
    {
        // Preserve absolute locators, including currently unavailable sources;
        // identity/support checks belong to the later physical protection gate.
        if (String.IsNullOrWhiteSpace(path) || path.Length > 32767 || path.Any(Char.IsControl) || !(path.Length >= 3 && Char.IsLetter(path[0]) && path[1] == ':' && (path[2] == '\\' || path[2] == '/') || path.StartsWith("\\\\", StringComparison.Ordinal))) throw Error("source-locator");
        return path;
    }
    private static Dictionary<string, object> Dict(object value) { var result = value as Dictionary<string, object>; if (result == null) throw Error("source-invalid-request"); return result; }
    private static void Keys(Dictionary<string, object> value, string[] fields) { if (value.Count != fields.Length || fields.Any(field => !value.ContainsKey(field))) throw Error("source-invalid-request"); }
    private static string Text(Dictionary<string, object> value, string key, int max) { object item; if (!value.TryGetValue(key, out item) || !(item is string) || String.IsNullOrWhiteSpace((string)item) || ((string)item).Length > max || ((string)item).Any(Char.IsControl)) throw Error("source-invalid-request"); return (string)item; }
    private static int Integer(Dictionary<string, object> value, string key) { object item; if (!value.TryGetValue(key, out item) || !(item is int) || (int)item < 0) throw Error("source-invalid-request"); return (int)item; }
    private static DocumentFileError Error(string code) { return new DocumentFileError(code, "Source registration was not accepted."); }
}
