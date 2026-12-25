using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Web.Script.Serialization;

internal static class AiLmStudio
{
    private static readonly string[] Efforts = { "off", "on", "low", "medium", "high" };
    internal static AiWireRequest Request(AiServiceConfig config, string key, bool models, string system, string text, int maxOutput)
    {
        Uri endpoint;
        if (!Uri.TryCreate(config.endpoint, UriKind.Absolute, out endpoint) || !endpoint.IsLoopback ||
            (endpoint.Scheme != "http" && endpoint.Scheme != "https") || endpoint.UserInfo.Length != 0 ||
            endpoint.Query.Length != 0 || endpoint.Fragment.Length != 0 || endpoint.AbsolutePath != "/v1/chat/completions")
            throw new AiServiceError("invalid-endpoint");
        var wire = new AiWireRequest { Url = endpoint.GetLeftPart(UriPartial.Authority) + (models ? "/api/v1/models" : "/api/v1/chat"), Method = models ? "GET" : "POST" };
        if (!String.IsNullOrEmpty(key)) wire.Headers["Authorization"] = "Bearer " + key;
        if (models) return wire;
        var body = new Dictionary<string,object> { {"model",config.model}, {"input",text}, {"system_prompt",system},
            {"store",false}, {"stream",false}, {"integrations",new object[0]} };
        if (!String.IsNullOrEmpty(config.reasoningEffort)) {
            if (!Efforts.Contains(config.reasoningEffort)) throw new AiServiceError("invalid-config");
            body["reasoning"] = config.reasoningEffort;
        }
        wire.Body = new JavaScriptSerializer().Serialize(body);
        wire.Headers["Content-Type"] = "application/json";
        return wire;
    }

    private static object Get(object record, string field) {
        var values = record as IDictionary<string,object>;
        object value;
        return values != null && values.TryGetValue(field,out value) ? value : null;
    }
    internal static object Result(bool models, Dictionary<string,object> value)
    {
        var items = Get(value,models ? "models" : "output") as IList;
        if (items == null) throw new AiServiceError("response-invalid");
        if (models) {
            var found = new List<AiModelInfo>();
            foreach (var row in items) {
                string id = Get(row,"key") as string;
                if (!Object.Equals(Get(row,"type"),"llm") || String.IsNullOrWhiteSpace(id)) continue;
                var options = Get(Get(Get(row,"capabilities"),"reasoning"),"allowed_options") as IList;
                string[] levels = options == null ? null : options.OfType<string>().Where(Efforts.Contains).Distinct().ToArray();
                found.Add(new AiModelInfo { id = id, name = Get(row,"display_name") as string, levels = levels != null && levels.Length > 0 ? levels : null,
                    images = Get(Get(row,"capabilities"),"vision") as bool? });
            }
            return found.ToArray();
        }
        var messages = new List<string>();
        foreach (var row in items) {
            var type = Get(row,"type") as string;
            if (type == "reasoning") continue;
            if (type != "message") throw new AiServiceError("response-invalid");
            var message = Get(row,"content") as string;
            if (message != null) messages.Add(message);
        }
        var result = String.Join("\n",messages);
        if (String.IsNullOrWhiteSpace(result)) throw new AiServiceError("response-invalid");
        return result;
    }
}
