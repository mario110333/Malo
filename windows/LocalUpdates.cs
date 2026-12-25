// Legacy callers receive an explicit reply. The preview has no local update source.
internal static class LocalUpdates {
    internal sealed class Request { public string requestId { get; set; } public string operation { get; set; } }

    internal static object Reject(Request request) {
        if (string.IsNullOrEmpty(request.requestId) || request.requestId.Length > 100 ||
            (request.operation != "check" && request.operation != "open")) return null;
        return new { type = "update-result", requestId = request.requestId, result = (object)null, error = "manual-update" };
    }
}
