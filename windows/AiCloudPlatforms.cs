using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal static class AiCloudPlatforms
{
    internal static bool IsEndpoint(string providerId, Uri endpoint)
    {
        if (!endpoint.IsAbsoluteUri || endpoint.Scheme != "https" || !endpoint.IsDefaultPort ||
            endpoint.UserInfo.Length != 0 || endpoint.Query.Length != 0 || endpoint.Fragment.Length != 0) return false;
        if (providerId == "bedrock" || providerId == "nova") {
            var region = Regex.Match(endpoint.Host, @"^bedrock-runtime\.([a-z]{2}(?:-[a-z]+)+-\d)\.amazonaws\.com(\.cn)?$");
            return region.Success && region.Groups[1].Value.StartsWith("cn-",StringComparison.Ordinal) == region.Groups[2].Success && endpoint.AbsolutePath == "/";
        }
        if (providerId != "vertex") return false;
        string path = endpoint.AbsolutePath.TrimEnd('/');
        if (path == "/v1/publishers/google") return endpoint.Host == "aiplatform.googleapis.com";
        var project = Regex.Match(path, @"^/v1/projects/([a-z][a-z0-9-]{4,28}[a-z0-9]|\d+)/locations/(global|[a-z]+(?:-[a-z]+)+\d+)$");
        if (!project.Success) return false;
        string location = project.Groups[2].Value;
        return endpoint.Host == (location == "global" ? "" : location + "-") + "aiplatform.googleapis.com";
    }

    internal static AiWireRequest Request(AiServiceConfig config, string credential, bool models, string system, string text, int maxOutput)
    {
        Uri endpoint;
        if (!Uri.TryCreate(config.endpoint, UriKind.Absolute, out endpoint) || !IsEndpoint(config.providerId, endpoint)) throw new AiServiceError("invalid-endpoint");
        if (String.IsNullOrWhiteSpace(credential) || credential.Any(Char.IsWhiteSpace)) throw new AiServiceError("invalid-config");
        string origin = endpoint.GetLeftPart(UriPartial.Authority), path = endpoint.AbsolutePath.TrimEnd('/');
        bool aws = config.providerId != "vertex", express = !aws && path == "/v1/publishers/google";
        var wire = new AiWireRequest { Method = models ? "GET" : "POST" };
        if (express) wire.Headers["x-goog-api-key"] = credential;
        else wire.Headers["Authorization"] = "Bearer " + credential;
        if (models) {
            if (express) throw new AiServiceError("discovery-unavailable");
            wire.Url = aws ? origin.Replace("://bedrock-runtime.","://bedrock.") + "/foundation-models?byOutputModality=TEXT"
                : origin + "/v1beta1/publishers/google/models?pageSize=1000";
            return wire;
        }

        if (String.IsNullOrWhiteSpace(config.model) || (!aws && !Regex.IsMatch(config.model,@"^[a-zA-Z0-9][a-zA-Z0-9._-]*$"))) throw new AiServiceError("invalid-config");
        var body = new Dictionary<string,object>();
        string model = Uri.EscapeDataString(config.model), effort = config.reasoningEffort;
        if (aws) {
            wire.Url = origin + "/model/" + model + "/converse";
            body["system"] = new[] { new { text = system } };
            body["messages"] = new[] { new { role = "user", content = new[] { new { text = text } } } };
            if (!String.IsNullOrEmpty(effort)) {
                if (!Regex.IsMatch(config.model,@"^(?:(?:us|eu|jp|global)\.)?amazon\.nova-2-lite-v1:0$") ||
                    !new[] { "disabled", "low", "medium", "high" }.Contains(effort)) throw new AiServiceError("invalid-config");
                var reasoning = new Dictionary<string,string> { { "type", effort == "disabled" ? "disabled" : "enabled" } };
                if (effort != "disabled") reasoning["maxReasoningEffort"] = effort;
                body["additionalModelRequestFields"] = new { reasoningConfig = reasoning };
            }
        } else {
            wire.Url = origin + path + (express ? "" : "/publishers/google") + "/models/" + model + ":generateContent";
            body["systemInstruction"] = new { parts = new[] { new { text = system } } };
            body["contents"] = new[] { new { role = "user", parts = new[] { new { text = text } } } };
            if (!String.IsNullOrEmpty(effort)) {
                var level = effort.ToUpperInvariant();
                if (!new[] { "MINIMAL","LOW","MEDIUM","HIGH","XHIGH" }.Contains(level)) throw new AiServiceError("invalid-config");
                body["generationConfig"] = new { thinkingConfig = new { thinkingLevel = level } };
            }
        }
        wire.Headers["Content-Type"] = "application/json";
        wire.Body = new JavaScriptSerializer().Serialize(body);
        return wire;
    }

    private static object Get(object source, string field)
    {
        var record = source as IDictionary<string,object>;
        object value;
        return record != null && record.TryGetValue(field,out value) ? value : null;
    }
    private static IEnumerable<object> Items(object value)
    {
        var list = value as IList;
        if (list == null) throw new AiServiceError("response-invalid");
        return list.Cast<object>();
    }
    internal static object Result(AiServiceConfig config, bool models, Dictionary<string,object> json,Action<string> onPartial=null)
    {
        bool aws = config.providerId != "vertex";
        if (models) {
            var found = new List<AiModelInfo>();
            foreach (var row in Items(Get(json,aws ? "modelSummaries" : "publisherModels"))) {
                string id, name;
                if (aws) {
                    if (!Object.Equals(Get(Get(row,"modelLifecycle"),"status"),"ACTIVE") ||
                        !Items(Get(row,"inputModalities")).Contains("TEXT") || !Items(Get(row,"outputModalities")).Contains("TEXT")) continue;
                    id = Get(row,"modelId") as string; name = Get(row,"modelName") as string;
                } else {
                    var resource = Get(row,"name") as string ?? "";
                    if (!Regex.IsMatch(resource,@"^publishers/google/models/gemini-[\w.-]+$") || Regex.IsMatch(resource,@"-(image|live|tts|embedding|audio|robotics|translate|omni)",RegexOptions.IgnoreCase)) continue;
                    id = resource.Substring(resource.LastIndexOf('/') + 1); name = Get(row,"displayName") as string;
                }
                if (!String.IsNullOrEmpty(id)) found.Add(new AiModelInfo { id = id, name = name });
            }
            return found.ToArray();
        }
        object candidate = aws ? null : Items(Get(json,"candidates")).FirstOrDefault();
        string stop = Get(aws ? (object)json : candidate,aws ? "stopReason" : "finishReason") as string;
        bool limited=stop=="MAX_TOKENS" || stop=="max_tokens";
        if (!limited && (aws ? stop != "end_turn" && stop != "stop_sequence" : stop != "STOP")) throw new AiServiceError("response-invalid");
        object parts = aws ? Get(Get(Get(json,"output"),"message"),"content") : Get(Get(candidate,"content"),"parts");
        if(limited && !(parts is IList))throw new AiServiceError("model-output-limit");
        var result = String.Concat(Items(parts).Where(p => !Object.Equals(Get(p,"thought"), true)).Select(p => Get(p,"text") as string));
        if(limited){if(onPartial!=null)onPartial(result);throw new AiServiceError("model-output-limit");}
        if (String.IsNullOrWhiteSpace(result)) throw new AiServiceError("response-invalid");
        return result;
    }
}
