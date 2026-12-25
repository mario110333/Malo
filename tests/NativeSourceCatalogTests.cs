using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal static class NativeSourceCatalogTests
{
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = NativeSourceCatalog.MaxFrame };
    private static int checks;
    private static void Check(bool value, string name) { if (!value) throw new Exception(name); checks++; Console.WriteLine("PASS " + name); }
    private static Dictionary<string, object> Dict(object value) { return (Dictionary<string, object>)Json.DeserializeObject(Json.Serialize(value)); }
    private static object Owner(string id, string path, params string[] unknown) { return new { ownerId = id, paths = new[] { new { @ref = "document", kind = "document", path = path } }, unknown = unknown }; }
    private static async Task<Dictionary<string, object>> Request(NativeSourceCatalog catalog, string operation, params object[] fields)
    {
        var request = new Dictionary<string, object> { { "protocol", 1 }, { "requestId", Guid.NewGuid().ToString("N") }, { "operation", operation } };
        if (operation != "capabilities") request.Add("hostSessionId", catalog.SessionId);
        for (int i = 0; i < fields.Length; i += 2) request.Add((string)fields[i], fields[i + 1]);
        return Dict(await catalog.Handle(Json.Serialize(request)));
    }
    private static Dictionary<string, object> Result(Dictionary<string, object> response) { Check((bool)response["ok"], "request accepted"); return (Dictionary<string, object>)response["result"]; }
    private static async Task Run()
    {
        var catalog = new NativeSourceCatalog("host");
        var malformed = new NativeSourceCatalog.Frame("{");
        Check(Failed(Dict(await catalog.HandleDecoded(malformed)), "source-invalid-request"), "malformed source frame fails before restore");
        var oversized = new NativeSourceCatalog.Frame(new string(' ', NativeSourceCatalog.MaxFrame + 1));
        Check(Failed(Dict(await catalog.HandleDecoded(oversized)), "source-frame-limit"), "oversized frame rejected before decoding");
        var capability = Result(await Request(catalog, "capabilities")); string boot = (string)capability["frontendEpoch"];
        Check(!(bool)capability["restored"] && !(bool)capability["catalogComplete"], "bridge readiness does not imply restored or complete");
        Result(await Request(catalog, "begin-restore", "expectedEpoch", boot, "frontendEpoch", "page-1"));
        Result(await Request(catalog, "sync", "frontendEpoch", "page-1", "sequence", 1, "owners", new[] { Owner("hidden-unloaded", @"D:\source\old.md", "assets-unverified") }, "complete", false));
        Check(catalog.KnownPaths().Contains(@"D:\source\old.md"), "cold manifest retained before physical access");
        var rejected = new NativeSourceCatalog.Frame(Json.Serialize(new { protocol = 1, requestId = "invalid-restore",
            operation = "sync", hostSessionId = catalog.SessionId, frontendEpoch = "page-1", sequence = 2, complete = true,
            owners = new[] { Owner("candidate", @"D:\source\candidate.md"), Owner("incomplete", @"D:\source\other.md", "missing") } }));
        Check(!(bool)Dict(await catalog.HandleDecoded(rejected))["ok"] &&
              catalog.KnownPaths().SequenceEqual(new[]{@"D:\source\old.md"}), "invalid decoded manifest cannot partly replace the last committed list");
        var ticket = await catalog.Reserve(@"D:\source\new.md");
        Result(await Request(catalog, "sync", "frontendEpoch", "page-1", "sequence", 2, "owners", new object[0], "complete", true));
        Check(catalog.KnownPaths().Contains(ticket.path), "older frontend snapshot cannot clear native pending");
        var wrong = await Request(catalog, "settle", "frontendEpoch", "page-1", "token", ticket.token, "ticketEpoch", ticket.epoch, "reservationOwner", "other-owner", "ownerId", "doc", "decision", "reject");
        Check(!(bool)wrong["ok"] && catalog.KnownPaths().Contains(ticket.path), "wrong reservation owner cannot release pending");
        Result(await Request(catalog, "settle", "frontendEpoch", "page-1", "token", ticket.token, "ticketEpoch", ticket.epoch, "reservationOwner", ticket.ownerId, "ownerId", "doc", "decision", "adopt"));
        Result(await Request(catalog, "sync", "frontendEpoch", "page-1", "sequence", 3, "owners", new object[0], "complete", true));
        Check(catalog.KnownPaths().Contains(ticket.path), "adopted owner survives manifest handoff gap");
        var stale = await Request(catalog, "sync", "frontendEpoch", "page-1", "sequence", 2, "owners", new[] { Owner("wrong", @"D:\bad.md") }, "complete", true);
        Check(!(bool)stale["ok"] && !catalog.KnownPaths().Contains(@"D:\bad.md"), "out of order sequence rejected atomically");
        Result(await Request(catalog, "sync", "frontendEpoch", "page-1", "sequence", 4, "owners", new[] { Owner("known", @"D:\source\kept.md", "unknown-original") }, "complete", false));
        var limit = await Request(catalog, "sync", "frontendEpoch", "page-1", "sequence", 5, "owners", Enumerable.Range(0, NativeSourceCatalog.MaxOwners + 1).Select(i => Owner("doc-" + i, @"D:\x.md")).ToArray(), "complete", true);
        Check(!(bool)limit["ok"] && catalog.KnownPaths().Contains(@"D:\source\kept.md"), "over limit keeps prior full table");
        var incomplete = await Request(catalog, "sync", "frontendEpoch", "page-1", "sequence", 5, "owners", new[] { Owner("unknown", @"D:\source\wrong.md", "missing") }, "complete", true);
        Check(!(bool)incomplete["ok"] && catalog.KnownPaths().Contains(@"D:\source\kept.md"), "unknown cannot be declared complete");
        Result(await Request(catalog, "begin-restore", "expectedEpoch", "page-1", "frontendEpoch", "page-2"));
        var epoch = await Request(catalog, "sync", "frontendEpoch", "page-1", "sequence", 99, "owners", new object[0], "complete", true);
        Check(!(bool)epoch["ok"] && catalog.KnownPaths().Contains(@"D:\source\kept.md"), "old page cannot erase new restore and old table stays");
        var status = Dict(await catalog.Status()); Check(!(bool)status["restored"] && (int)status["acceptedSequence"] == 0 && !(bool)status["replacementReady"], "new epoch requires independent restore acknowledgement");
        var failed = await catalog.Reserve(@"D:\source\failed.md"); await catalog.RejectFailed(failed);
        Check(!catalog.KnownPaths().Contains(failed.path) && catalog.KnownPaths().Contains(ticket.path), "failed read releases only exact pending ticket");
        await catalog.Pause(true); bool blocked = false;
        try { await catalog.Reserve(@"D:\source\blocked.md"); } catch (DocumentFileError error) { blocked = error.Code == "source-closing"; }
        Check(blocked, "close seals new reservations");
        await catalog.Pause(false); var resumed = await catalog.Reserve(@"D:\source\resumed.md"); await catalog.RejectFailed(resumed);
        Check(!catalog.KnownPaths().Contains(resumed.path), "cancel close resumes exact reservation lifecycle");
        var entered = new ManualResetEventSlim(); var release = new ManualResetEventSlim();
        Task commit = Task.Run(() => catalog.Final(() => { entered.Set(); release.Wait(); return true; }));
        Check(entered.Wait(5000), "final I/O entered ordering gate");
        Task<NativeSourceTicket> queued = catalog.Reserve(@"D:\source\after-commit.md");
        Check(!queued.IsCompleted, "new open cannot read while final I/O owns gate"); release.Set(); await commit;
        var after = await queued; Check(catalog.KnownPaths().Contains(after.path), "new open admitted after final I/O release");
        entered.Dispose(); release.Dispose();
        await RunRecovery();
        Console.WriteLine("ASSERTIONS " + checks);
    }
    private static Dictionary<string, object> Accepted(Dictionary<string, object> response)
    {
        if (!(bool)response["ok"]) throw new Exception("Unexpected source error: " + Json.Serialize(response["error"]));
        return (Dictionary<string, object>)response["result"];
    }
    private static bool Failed(Dictionary<string, object> response, string code) { return !(bool)response["ok"] && (string)((Dictionary<string, object>)response["error"])["code"] == code; }
    private static object Claim(NativeSourceTicket ticket) { return new { token = ticket.token, epoch = ticket.epoch, ownerId = ticket.ownerId }; }
    private static async Task<NativeSourceCatalog> LiveCatalog(string epoch)
    {
        var catalog = new NativeSourceCatalog("host-" + epoch);
        var state = Dict(await catalog.Status());
        Accepted(await Request(catalog, "begin-restore", "expectedEpoch", state["frontendEpoch"], "frontendEpoch", epoch));
        return catalog;
    }
    private static async Task Sync(NativeSourceCatalog catalog, string epoch, int sequence, params object[] owners)
    {
        Accepted(await Request(catalog, "sync", "frontendEpoch", epoch, "sequence", sequence, "owners", owners, "complete", false));
    }
    private static Task<Dictionary<string, object>> Settle(NativeSourceCatalog catalog, string epoch, NativeSourceTicket ticket, string owner, string decision)
    {
        return Request(catalog, "settle", "frontendEpoch", epoch, "token", ticket.token, "ticketEpoch", ticket.epoch, "reservationOwner", ticket.ownerId, "ownerId", owner, "decision", decision);
    }
    private static Task<Dictionary<string, object>> GetClaims(NativeSourceCatalog catalog, string epoch, int sequence, string owner)
    {
        return Request(catalog, "claims", "frontendEpoch", epoch, "sequence", sequence, "ownerId", owner);
    }
    private static Task<Dictionary<string, object>> Handoff(NativeSourceCatalog catalog, string epoch, int sequence, string owner, params object[] claims)
    {
        return Request(catalog, "handoff", "frontendEpoch", epoch, "sequence", sequence, "ownerId", owner, "claims", claims);
    }
    private static async Task ExpectReservationError(NativeSourceCatalog catalog, string path, string epoch, string owner, string code, string name)
    {
        bool rejected = false;
        try { await catalog.ReserveForOwner(path, epoch, owner); } catch (DocumentFileError error) { rejected = error.Code == code; }
        Check(rejected, name);
    }
    private sealed class Deadline : IDisposable
    {
        internal Action Fire;
        internal bool Disposed;
        public void Dispose() { Disposed = true; }
    }
    private static async Task RunRecovery()
    {
        const string epoch = "restart", owner = "doc", path = @"D:\source\saved.md";
        var catalog = await LiveCatalog(epoch);
        var deadlines = new List<Deadline>();
        Func<int,Action,IDisposable> schedule = (delay, fire) => {
            if (delay != 30000) throw new Exception("Unexpected restart reservation lifetime");
            var deadline = new Deadline { Fire = fire };
            deadlines.Add(deadline);
            return deadline;
        };
        var writer = await catalog.ReserveForOwner(path, epoch, owner);
        var lost = await catalog.ReserveForRecovery(path, epoch, owner, schedule);
        var retry = await catalog.ReserveForRecovery(path, epoch, owner, schedule);
        Check(deadlines.Count == 2 && lost.token != retry.token, "independent restart reservations expire even if their replies are lost");
        Check(Failed(await Settle(catalog, epoch, retry, "other", "adopt"), "source-owner") && !deadlines[1].Disposed,
              "wrong owner cannot settle or disarm a recovery reservation");
        deadlines[0].Fire();
        Check(deadlines[0].Disposed && (int)Dict(await catalog.Status())["pendingCount"] == 2,
              "lost reply frees only its reservation, leaving the writer and explicit retry intact");
        Check(Failed(await Settle(catalog, epoch, lost, owner, "adopt"), "source-token"), "late recovery cannot adopt an expired ticket");
        Accepted(await Settle(catalog, epoch, retry, owner, "adopt"));
        Check(deadlines[1].Disposed, "adoption immediately releases the timer");
        deadlines[1].Fire(); // A timer callback may already be queued when it is disposed.
        var status = Dict(await catalog.Status());
        Check((int)status["adoptedCount"] == 1 && (int)status["pendingCount"] == 1,
              "late expiration cannot release an adopted claim or a normal writer");
        Accepted(await Settle(catalog, epoch, writer, owner, "reject"));
        Check(catalog.KnownPaths().Contains(path), "adopted source survives until ordinary manifest handoff");
        var rejected = await catalog.ReserveForRecovery(path, epoch, owner, schedule);
        Accepted(await Settle(catalog, epoch, rejected, owner, "reject"));
        Check(deadlines[2].Disposed && (int)Dict(await catalog.Status())["pendingCount"] == 0, "explicit rejection disarms recovery cleanup");
    }
    private static async Task RunLive()
    {
        Console.WriteLine("GROUP owner-bound reservation and settle");
        var catalog = await LiveCatalog("live-1");
        await ExpectReservationError(catalog, @"D:\source\stale.md", "old-page", "doc-a", "source-epoch", "owner reservation rejects stale epoch");
        await ExpectReservationError(catalog, @"D:\source\invalid.md", "live-1", "", "source-invalid-request", "owner reservation requires bounded document owner");
        await catalog.Pause(true);
        await ExpectReservationError(catalog, @"D:\source\closing.md", "live-1", "doc-a", "source-closing", "owner reservation observes closing gate");
        await catalog.Pause(false);
        var bound = await catalog.ReserveForOwner(@"D:\source\bound.md", "live-1", "doc-a");
        Check(bound.documentOwner == "doc-a" && bound.epoch == "live-1" && (int)Dict(await catalog.Status())["pendingCount"] == 1, "accurate owner reserved before read and no failed reservation retained");
        Check(Failed(await Settle(catalog, "live-1", bound, "doc-b", "adopt"), "source-owner") && Failed(await Settle(catalog, "live-1", bound, "doc-b", "reject"), "source-owner"), "bound ticket rejects other document adopt and reject");
        Check((int)Dict(await catalog.Status())["pendingCount"] == 1, "wrong owner leaves bound pending intact");
        var reject = await catalog.ReserveForOwner(@"D:\source\rejected.md", "live-1", "doc-a");
        Accepted(await Settle(catalog, "live-1", reject, "doc-a", "reject"));
        var ordinary = await catalog.Reserve(@"D:\source\ordinary.md");
        Check(ordinary.documentOwner == null && Failed(await Settle(catalog, "live-1", ordinary, "doc-a", "reject"), "source-owner"), "ordinary open retains null binding and reject requires reservation owner");
        Accepted(await Settle(catalog, "live-1", ordinary, ordinary.ownerId, "reject"));
        Accepted(await Settle(catalog, "live-1", bound, "doc-a", "adopt"));
        Check((int)Dict(await catalog.Status())["pendingCount"] == 0 && (int)Dict(await catalog.Status())["adoptedCount"] == 1, "accurate adopt and exact rejects settle only their tickets");

        Console.WriteLine("GROUP confirmed manifest and exact coverage");
        Check(Failed(await GetClaims(catalog, "live-1", 0, "doc-a"), "source-restore-required") && Failed(await Handoff(catalog, "live-1", 0, "doc-a", Claim(bound)), "source-restore-required"), "claims and handoff require confirmed positive restore sequence");
        await Sync(catalog, "live-1", 1);
        var uncovered = Accepted(await GetClaims(catalog, "live-1", 1, "doc-a"));
        Check(((object[])uncovered["claims"]).Length == 0 && (int)uncovered["remainingCount"] == 1 && (int)uncovered["blockedCount"] == 1, "absent manifest owner reports all adopted blocked without release");
        await Sync(catalog, "live-1", 2, Owner("doc-b", bound.path));
        Check((int)Accepted(await GetClaims(catalog, "live-1", 2, "doc-a"))["blockedCount"] == 1, "another document manifest cannot cover adopted path");
        await Sync(catalog, "live-1", 3, Owner("doc-a", @"D:/source/bound.md"));
        Check((int)Accepted(await GetClaims(catalog, "live-1", 3, "doc-a"))["blockedCount"] == 1, "slash rewriting is not exact name coverage");
        await Sync(catalog, "live-1", 4, Owner("doc-a", @"d:\SOURCE\BOUND.md", "assets-unverified"));
        int beforeClaims = (int)Dict(await catalog.Status())["revision"];
        var covered = Accepted(await GetClaims(catalog, "live-1", 4, "doc-a"));
        var wireClaim = (Dictionary<string, object>)((object[])covered["claims"])[0];
        Check((int)covered["remainingCount"] == 1 && (int)covered["blockedCount"] == 0 && wireClaim.Count == 4 && (string)wireClaim["token"] == bound.token && (string)wireClaim["epoch"] == bound.epoch && (string)wireClaim["ownerId"] == bound.ownerId && (string)wireClaim["path"] == bound.path, "claims preserve exact ticket epoch and reservation owner with ordinal ignore case coverage");
        var claimState = (Dictionary<string, object>)covered["state"];
        Check((int)claimState["revision"] == beforeClaims && !(bool)claimState["catalogComplete"] && !(bool)claimState["replacementReady"] && ((object[])claimState["gaps"]).Length == 4, "claims are read only and preserve incomplete catalog gaps");

        Console.WriteLine("GROUP atomic invalid claims and stale confirmation");
        var second = await catalog.ReserveForOwner(bound.path, "live-1", "doc-a");
        Accepted(await Settle(catalog, "live-1", second, "doc-a", "adopt"));
        int stableRevision = (int)Dict(await catalog.Status())["revision"];
        Check(Failed(await Handoff(catalog, "live-1", 4, "doc-a", Claim(bound), new { token = second.token, epoch = second.epoch, ownerId = "wrong" }), "source-handoff-conflict"), "one wrong reservation owner rejects entire batch");
        Check(Failed(await Handoff(catalog, "live-1", 4, "doc-a", new { token = bound.token, epoch = "wrong", ownerId = bound.ownerId }), "source-handoff-conflict"), "wrong ticket epoch rejects exact claim");
        Check(Failed(await Handoff(catalog, "live-1", 4, "doc-a", new { token = "unknown", epoch = bound.epoch, ownerId = bound.ownerId }), "source-handoff-conflict") && Failed(await Handoff(catalog, "live-1", 4, "doc-b", Claim(bound)), "source-handoff-conflict"), "unknown token and wrong document cannot release adopted");
        Check(Failed(await Handoff(catalog, "live-1", 4, "doc-a", Claim(bound), Claim(bound)), "source-invalid-request") && Failed(await Handoff(catalog, "live-1", 4, "doc-a"), "source-limit") && Failed(await Handoff(catalog, "live-1", 4, "doc-a", Enumerable.Range(0, 33).Select(i => (object)new { token = "t" + i, epoch = "live-1", ownerId = "r" + i }).ToArray()), "source-limit"), "duplicate empty and over budget batches reject without truncation");
        Check(Failed(await GetClaims(catalog, "live-1", 3, "doc-a"), "source-sequence") && Failed(await Handoff(catalog, "live-1", 5, "doc-a", Claim(bound)), "source-sequence") && Failed(await Handoff(catalog, "old-page", 4, "doc-a", Claim(bound)), "source-epoch"), "old future sequence and old frontend epoch reject");
        var preserved = Dict(await catalog.Status());
        Check((int)preserved["revision"] == stableRevision && (int)preserved["adoptedCount"] == 2, "all failed batches preserve revision and both adopted references");
        await Sync(catalog, "live-1", 5, Owner("doc-a", @"D:\source\different.md"));
        Check(Failed(await Handoff(catalog, "live-1", 4, "doc-a", Claim(bound)), "source-sequence") && Failed(await Handoff(catalog, "live-1", 5, "doc-a", Claim(bound)), "source-handoff-conflict") && (int)Dict(await catalog.Status())["adoptedCount"] == 2, "manifest change invalidates stale and now uncovered handoff");

        Console.WriteLine("GROUP interleaved pending and adopted references");
        await Sync(catalog, "live-1", 6, Owner("doc-a", bound.path), Owner("doc-b", @"D:\source\other.md"));
        var pending = await catalog.ReserveForOwner(bound.path, "live-1", "doc-a");
        var later = await catalog.ReserveForOwner(bound.path, "live-1", "doc-a");
        Accepted(await Settle(catalog, "live-1", later, "doc-a", "adopt"));
        var other = await catalog.ReserveForOwner(@"D:\source\other.md", "live-1", "doc-b");
        Accepted(await Settle(catalog, "live-1", other, "doc-b", "adopt"));
        Check(Failed(await Handoff(catalog, "live-1", 6, "doc-a", Claim(bound), Claim(pending)), "source-handoff-conflict") && (int)Dict(await catalog.Status())["pendingCount"] == 1, "pending token cannot be handed off and mixed batch preserves adopted");
        var released = Accepted(await Handoff(catalog, "live-1", 6, "doc-a", Claim(bound), Claim(second)));
        Check(!released.ContainsKey("claims") && (int)released["adoptedCount"] == 2 && (int)released["pendingCount"] == 1, "handoff returns State and releases only listed adopted references");
        var remaining = Accepted(await GetClaims(catalog, "live-1", 6, "doc-a"));
        Check((int)remaining["remainingCount"] == 1 && (string)((Dictionary<string, object>)((object[])remaining["claims"])[0])["token"] == later.token && (int)Accepted(await GetClaims(catalog, "live-1", 6, "doc-b"))["remainingCount"] == 1, "later adopted and other owner survive earlier exact batch");
        Check(Failed(await Handoff(catalog, "live-1", 6, "doc-a", Claim(bound)), "source-handoff-conflict"), "replayed released token fails without collateral release");
        Accepted(await Settle(catalog, "live-1", pending, "doc-a", "adopt"));
        Accepted(await Handoff(catalog, "live-1", 6, "doc-a", Claim(later), Claim(pending)));
        Check((int)Accepted(await GetClaims(catalog, "live-1", 6, "doc-a"))["remainingCount"] == 0 && (int)Dict(await catalog.Status())["adoptedCount"] == 1, "owner empties only after all explicit adopted handoffs");
        Accepted(await Request(catalog, "begin-restore", "expectedEpoch", "live-1", "frontendEpoch", "live-2"));
        Check(Failed(await GetClaims(catalog, "live-2", 6, "doc-b"), "source-restore-required") && Failed(await Handoff(catalog, "live-1", 6, "doc-b", Claim(other)), "source-epoch"), "new restore epoch blocks handoff while retaining prior adopted");
        await Sync(catalog, "live-2", 1, Owner("doc-b", other.path));
        Accepted(await Handoff(catalog, "live-2", 1, "doc-b", Claim(other)));
        Check((int)Dict(await catalog.Status())["adoptedCount"] == 0, "exact old ticket epoch can hand off after new frontend confirms matching owner manifest");

        Console.WriteLine("GROUP claims cap pending budget and full native reference budget");
        var budget = await LiveCatalog("budget");
        const string budgetPath = @"D:\source\budget.md";
        await Sync(budget, "budget", 1, Owner("doc", budgetPath));
        var holds = new List<NativeSourceTicket>();
        for (int i = 0; i < NativeSourceCatalog.MaxPending; i++) holds.Add(await budget.ReserveForOwner(budgetPath, "budget", "doc"));
        await ExpectReservationError(budget, budgetPath, "budget", "doc", "source-limit", "owner reservation enforces pending budget without partial registration");
        foreach (var item in holds) Accepted(await Settle(budget, "budget", item, "doc", "adopt"));
        for (int i = holds.Count; i < NativeSourceCatalog.MaxPaths; i++) {
            var item = await budget.ReserveForOwner(budgetPath, "budget", "doc");
            Accepted(await Settle(budget, "budget", item, "doc", "adopt"));
        }
        var full = Accepted(await GetClaims(budget, "budget", 1, "doc"));
        Check(((object[])full["claims"]).Length == 32 && (int)full["remainingCount"] == NativeSourceCatalog.MaxPaths && (int)full["blockedCount"] == 0, "claims cap at 32 while reporting all adopted references");
        await ExpectReservationError(budget, budgetPath, "budget", "doc", "source-limit", "full native reference budget rejects new owner reservation");
        Check((int)Dict(await budget.Status())["pendingCount"] == 0 && (int)Dict(await budget.Status())["adoptedCount"] == NativeSourceCatalog.MaxPaths, "budget failure keeps all adopted and no partial pending");
        var batch = ((object[])full["claims"]).Select(item => { var entry = (Dictionary<string, object>)item; return (object)new { token = entry["token"], epoch = entry["epoch"], ownerId = entry["ownerId"] }; }).ToArray();
        Accepted(await Handoff(budget, "budget", 1, "doc", batch));
        for (int i = 0; i < 32; i++) holds.Add(await budget.ReserveForOwner(budgetPath, "budget", "doc"));
        Check((int)Dict(await budget.Status())["adoptedCount"] == NativeSourceCatalog.MaxPaths - 32 && (int)Dict(await budget.Status())["pendingCount"] == 32, "successful exact handoff recovers 32 native reference slots");
        await ExpectReservationError(budget, budgetPath, "budget", "doc", "source-limit", "reused native budget stays bounded at exact cap");
        foreach (var item in holds.Skip(NativeSourceCatalog.MaxPending)) await budget.RejectFailed(item);
        Check((int)Dict(await budget.Status())["pendingCount"] == 0, "test releases all remaining pending read reservations");
        Console.WriteLine("LIVE_GROUPS 5");
        Console.WriteLine("LIVE_ASSERTIONS " + checks);
    }
    private static async Task RunFence()
    {
        var catalog = await LiveCatalog("fence-1");
        const string path = @"D:\source\fence.md", otherPath = @"D:\source\other.md", pendingPath = @"D:\source\pending.md";
        await Sync(catalog, "fence-1", 1, Owner("doc", path), Owner("other", otherPath));
        var committed = await catalog.ReserveForOwner(path, "fence-1", "doc");
        var other = await catalog.ReserveForOwner(otherPath, "fence-1", "other");
        var pending = await catalog.ReserveForOwner(pendingPath, "fence-1", "doc");
        Accepted(await Settle(catalog, "fence-1", committed, "doc", "adopt"));
        Accepted(await Settle(catalog, "fence-1", other, "other", "adopt"));
        await Sync(catalog, "fence-1", 2, Owner("doc", path), Owner("other", otherPath));
        // Execute the actual native handoff but deliberately do not deliver its
        // result to a frontend. No transport timeout can decide this outcome.
        var lost = Accepted(await Handoff(catalog, "fence-1", 2, "doc", Claim(committed)));
        Check((int)lost["adoptedCount"] == 1 && (int)lost["pendingCount"] == 1, "lost acknowledgement does not undo native handoff or release other owner and pending");
        await Sync(catalog, "fence-1", 3, Owner("doc", path), Owner("other", otherPath));
        var actual = Accepted(await GetClaims(catalog, "fence-1", 3, "doc"));
        Check((int)actual["remainingCount"] == 0 && (int)actual["blockedCount"] == 0 && (int)Accepted(await GetClaims(catalog, "fence-1", 3, "other"))["remainingCount"] == 1, "confirmed newer manifest observes exact empty owner while unrelated owner survives");

        int fencedRevision = (int)Dict(await catalog.Status())["revision"];
        var lateSync = await Request(catalog, "sync", "frontendEpoch", "fence-1", "sequence", 2, "owners", new[] { Owner("wrong", @"D:\source\late.md") }, "complete", false);
        Check(Failed(lateSync, "source-sequence") && (int)Dict(await catalog.Status())["revision"] == fencedRevision && !catalog.KnownPaths().Contains(@"D:\source\late.md"), "original sync arriving only after newer confirmation cannot replace the manifest");

        var delayed = await catalog.ReserveForOwner(path, "fence-1", "doc");
        Accepted(await Settle(catalog, "fence-1", delayed, "doc", "adopt"));
        var oldClaims = Accepted(await GetClaims(catalog, "fence-1", 3, "doc"));
        Check((int)oldClaims["remainingCount"] == 1, "not-yet-executed original handoff has a real adopted reference");
        await Sync(catalog, "fence-1", 4, Owner("doc", path), Owner("other", otherPath));
        fencedRevision = (int)Dict(await catalog.Status())["revision"];
        var lateHandoff = await Handoff(catalog, "fence-1", 3, "doc", Claim(delayed));
        Check(Failed(lateHandoff, "source-sequence") && (int)Dict(await catalog.Status())["revision"] == fencedRevision && (int)Dict(await catalog.Status())["adoptedCount"] == 2, "original handoff arriving after newer confirmation cannot retire any reference");
        var fresh = Accepted(await GetClaims(catalog, "fence-1", 4, "doc"));
        var exact = (Dictionary<string, object>)((object[])fresh["claims"])[0];
        Check((int)fresh["remainingCount"] == 1 && (string)exact["token"] == delayed.token && (string)exact["ownerId"] == delayed.ownerId && (string)exact["epoch"] == delayed.epoch, "new owner query returns the still-live exact claim instead of replaying old intent");
        Accepted(await Handoff(catalog, "fence-1", 4, "doc", new { token = exact["token"], epoch = exact["epoch"], ownerId = exact["ownerId"] }));
        Check((int)Accepted(await GetClaims(catalog, "fence-1", 4, "doc"))["remainingCount"] == 0 && (int)Dict(await catalog.Status())["pendingCount"] == 1 && (int)Dict(await catalog.Status())["adoptedCount"] == 1, "fresh explicit handoff drains only target adopted references and retains pending and other owner");
        Accepted(await Request(catalog, "begin-restore", "expectedEpoch", "fence-1", "frontendEpoch", "fence-2"));
        await Sync(catalog, "fence-2", 1, Owner("doc", path), Owner("other", otherPath));
        Check(Failed(await Handoff(catalog, "fence-1", 4, "other", Claim(other)), "source-epoch") && Failed(await Request(catalog, "sync", "frontendEpoch", "fence-1", "sequence", 99, "owners", new object[0], "complete", true), "source-epoch"), "late old epoch cannot mutate the new frontend association");
        Check(catalog.KnownPaths().Contains(path) && catalog.KnownPaths().Contains(otherPath) && catalog.KnownPaths().Contains(pendingPath), "all remaining manifest pending and other-owner roots remain protected after fences");
        await catalog.RejectFailed(pending);
        Accepted(await Handoff(catalog, "fence-2", 1, "other", Claim(other)));
        Check((int)Dict(await catalog.Status())["pendingCount"] == 0 && (int)Dict(await catalog.Status())["adoptedCount"] == 0, "test retires only its final known pending and adopted references");
        Console.WriteLine("FENCE_ASSERTIONS " + checks);
    }
    private static int Main(string[] args) { try { if (args.Length == 1 && args[0] == "live") RunLive().GetAwaiter().GetResult(); else if (args.Length == 1 && args[0] == "fence") RunFence().GetAwaiter().GetResult(); else if (args.Length == 0) Run().GetAwaiter().GetResult(); else throw new Exception("Use no argument for legacy core, live or fence for isolated groups."); return 0; } catch (Exception error) { Console.Error.WriteLine(error); return 1; } }
}
