using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal static class AiServiceTests
{
    private const string TestKey = "fake-native-selection-ai-key";
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 };
    private static int checks;
    private static void Check(bool value, string label) { if (!value) throw new Exception(label); checks++; Console.WriteLine("PASS: " + label); }
    private static void Error(Action run, string code, string label)
    {
        try { run(); } catch (AiServiceError error) { Check(error.Code == code && error.Message == code, label); return; }
        throw new Exception("Expected safe error: " + label);
    }
    private static async Task ErrorAsync(Task run, string code, string label)
    {
        try { await run; } catch (AiServiceError error) { Check(error.Code == code && error.Message == code, label); return; }
        throw new Exception("Expected safe error: " + label);
    }
    private static AiServiceConfig Config(string endpoint, string model = "test-model") { return new AiServiceConfig { endpoint = endpoint, model = model }; }
    private static string Completion(string text) { return Json.Serialize(new { choices = new[] { new { message = new { role = "assistant", content = text }, finish_reason = "stop" } } }); }
    private static string EvidenceRequest()
    {
        return Json.Serialize(new { question = "费用？", allowGeneralKnowledge = false, evidence = new { schema = 1,
            materials = new[] { new { documentId = "contract", revision = "saved:3", representation = "manuscript", title = "合同",
                coverage = new { method = "selection", totalUnits = (int?)null, examinedUnitIds = new[] { "p1" }, omitted = new[] { "未检查其他范围" } } } },
            fragments = new[] { new { id = "e1", documentId = "contract", location = new { unitId = "p1", blockId = "p1" }, start = 0, end = 7, quote = "费用120元。" } } } });
    }

    private sealed class Provider : IDisposable
    {
        internal readonly TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
        internal readonly TaskCompletionSource<bool> Seen = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        internal string Body;
        internal string Headers;
        private readonly string responseBody;
        private readonly Task waitForBody;
        private readonly int status;
        private readonly bool wait;
        private readonly bool broken;
        private readonly bool chunked;
        private readonly CancellationTokenSource stop = new CancellationTokenSource();
        private readonly Task running;
        internal string Endpoint { get { return "http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port + "/v1/chat/completions"; } }
        internal Provider(string body, int code = 200, bool delayed = false, bool disconnect = false, bool transferChunks = false, Task waitForBody = null)
        {
            this.waitForBody = waitForBody;
            responseBody = body; status = code; wait = delayed; broken = disconnect; chunked = transferChunks;
            listener.Start(); running = Run();
        }
        private async Task Run()
        {
            try
            {
                using (var client = await listener.AcceptTcpClientAsync())
                using (var stream = client.GetStream())
                {
                    var headerBytes = new List<byte>();
                    var one = new byte[1];
                    while (headerBytes.Count < 16384)
                    {
                        if (await stream.ReadAsync(one, 0, 1, stop.Token) == 0) throw new IOException();
                        headerBytes.Add(one[0]);
                        int count = headerBytes.Count;
                        if (count >= 4 && headerBytes[count - 4] == 13 && headerBytes[count - 3] == 10 && headerBytes[count - 2] == 13 && headerBytes[count - 1] == 10) break;
                    }
                    Headers = Encoding.ASCII.GetString(headerBytes.ToArray());
                    int length = 0;
                    foreach (string line in Headers.Split(new[] { "\r\n" }, StringSplitOptions.None))
                        if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase)) length = Int32.Parse(line.Substring(15).Trim());
                    if (Headers.IndexOf("100-continue", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        byte[] interim = Encoding.ASCII.GetBytes("HTTP/1.1 100 Continue\r\n\r\n");
                        await stream.WriteAsync(interim, 0, interim.Length, stop.Token);
                    }
                    var bytes = new byte[length]; int offset = 0;
                    while (offset < length)
                    {
                        int read = await stream.ReadAsync(bytes, offset, length - offset, stop.Token);
                        if (read == 0) throw new IOException();
                        offset += read;
                    }
                    Body = Encoding.UTF8.GetString(bytes); Seen.TrySetResult(true);
                    if (broken) return;
                    if (wait) { await Task.Delay(Timeout.Infinite, stop.Token); return; }
                    byte[] body = Encoding.UTF8.GetBytes(responseBody);
                    string header = "HTTP/1.1 " + status + " Test\r\nContent-Type: application/json\r\nConnection: close\r\n";
                    if (status == 307) header += "Location: http://127.0.0.1:1/forbidden/chat/completions\r\n";
                    header += chunked ? "Transfer-Encoding: chunked\r\n\r\n" : "Content-Length: " + body.Length + "\r\n\r\n";
                    byte[] prefix = Encoding.ASCII.GetBytes(header);
                    await stream.WriteAsync(prefix, 0, prefix.Length, stop.Token);
                    if (waitForBody != null) await waitForBody;
                    if (chunked)
                    {
                        byte[] framing = Encoding.ASCII.GetBytes(body.Length.ToString("x") + "\r\n");
                        await stream.WriteAsync(framing, 0, framing.Length, stop.Token);
                    }
                    await stream.WriteAsync(body, 0, body.Length, stop.Token);
                    if (chunked)
                    {
                        byte[] ending = Encoding.ASCII.GetBytes("\r\n0\r\n\r\n");
                        await stream.WriteAsync(ending, 0, ending.Length, stop.Token);
                    }
                }
            }
            catch (Exception error) { if (!stop.IsCancellationRequested && !Seen.Task.IsCompleted) Seen.TrySetException(error); }
        }
        public void Dispose()
        {
            stop.Cancel(); listener.Stop();
            if (!running.Wait(5000)) throw new Exception("Mock provider did not release its resources");
            stop.Dispose();
        }
    }

    private static async Task ProfilesAndTools(string root)
    {
        string folder = Path.Combine(root, "legacy-profile");
        Directory.CreateDirectory(folder);
        var legacy = new { config = Config("https://example.com/v1/chat/completions"), key = TestKey };
        File.WriteAllBytes(Path.Combine(folder, "selection-ai.protected"), ProtectedData.Protect(Encoding.UTF8.GetBytes(Json.Serialize(legacy)),
            Encoding.UTF8.GetBytes("Malo.SelectionAi.Credentials.v1"), DataProtectionScope.CurrentUser));
        using (var ai = new AiService(folder))
        {
            Check(ai.GetStatus().profiles.Length == 1, "legacy encrypted single profile reopens without migration or new key");
            foreach (var config in new[] {
                Config("https://api.deepseek.com/chat/completions", "deepseek-flash"), Config("https://api.deepseek.com/v1/chat/completions", "deepseek-v4-pro"),
                Config("https://api.openai.com/v1/chat/completions", "gpt-5.4"), Config("https://api.openai.com/v1/chat/completions", "gpt-5.2"),
                Config("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "gemini-4-hydrogen"),
                Config("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "gemini-4-neon") })
            {
                bool deep = config.model.StartsWith("deepseek"), gemini = config.model.StartsWith("gemini");
                var expected = deep ? new[] {"disabled","low","high","max"} : gemini ? new[] {"low","medium","high","xhigh"} : new[] {"none","low","medium","high","xhigh"};
                Check(String.Join(",", AiService.ReasoningLevels(config)) == String.Join(",", expected), "documented model-specific effort levels " + config.model);
                foreach (var effort in expected)
                {
                    config.reasoningEffort = effort;
                    var body = AiService.RequestBody(AiService.NormalizeConfig(config), "instruction", "passage");
                    Check(deep && effort == "disabled" ? !body.ContainsKey("reasoning_effort") : (string)body["reasoning_effort"] == effort, "native effort encoding " + config.model + " " + effort);
                    Check(deep ? Json.Serialize(body["thinking"]).Contains(effort == "disabled" ? "disabled" : "enabled") : !body.ContainsKey("thinking"), "native thinking toggle " + config.model + " " + effort);
                }
                config.reasoningEffort = null;
                Check(!AiService.RequestBody(config, "instruction", "passage").ContainsKey("reasoning_effort"), "service default sends no effort");
            }
            var known = Config("https://api.deepseek.com/chat/completions", "deepseek-flash");
            ai.Configure(known, "fixture-other-service");
            known.reasoningEffort = "max"; ai.Configure(known, null);
            ai.Configure(legacy.config, null);
            Check(ai.GetStatus().profiles.Length == 2 && ai.GetStatus().config.model == "test-model", "selecting old saved service retains second encrypted profile");
            ai.Configure(known, "fixture-updated-secondary", false);
            Check(ai.GetStatus().config.endpoint == legacy.config.endpoint && ai.GetStatus().profiles.Length == 2, "storing secondary profile preserves active service");
            ai.Configure(known, null);
            ai.Configure(legacy.config, null, false);
            Check(ai.GetStatus().config.endpoint == known.endpoint, "storing first profile after switching preserves the selected service");
            ai.Configure(legacy.config, null);
            Error(() => ai.Configure(Config("https://other.invalid/v1/chat/completions"), null), "invalid-config", "new origin cannot reuse a stored key");
            known.model = "unknown"; Error(() => ai.Configure(known, null), "invalid-config", "unknown model rejects forced reasoning options");
        }
        using (var ai = new AiService(folder))
        using (var provider = new Provider(Completion(new string('结', 200000))))
        {
            Check(ai.GetStatus().profiles[1].reasoningEffort == "max", "service settings and active endpoint survive native process restart");
            ai.Clear(legacy.config.endpoint);
            Check(ai.GetStatus().profiles.Length == 1 && ai.GetStatus().config.model == "deepseek-flash", "removing one service preserves the other");
            ai.Configure(Config(provider.Endpoint), TestKey);
            string text = new string('全', 100000), instruction = "逐项核对";
            string answer = await ai.RequestAsync("custom-one", "custom:fixture", text, instruction, "document");
            Check(answer.Length == 200000 && provider.Body.Contains(instruction) && provider.Body.Contains(text), "100k full document and 200k expanded answer survive native transport intact");
            await ErrorAsync(ai.RequestAsync("too-big", "custom:fixture", text + "末", instruction, "document"), "request-too-large", "native rejects oversized document before network");
            await ErrorAsync(ai.RequestAsync("no-tool", "custom:fixture", text, null, "document"), "request-invalid", "custom actions require an explicit instruction");
            await ErrorAsync(ai.RequestAsync("fixed-scope", "evidence-answer", EvidenceRequest(), instruction), "request-invalid", "custom settings cannot replace evidence system instructions");
            using (var tooLong = new Provider(Completion(new string('逾', 200001))))
            {
                ai.Configure(Config(tooLong.Endpoint), TestKey);
                await ErrorAsync(ai.RequestAsync("long-result", "rewrite", "原文", instruction, "document"), "response-too-large", "200001-character document response rejected without truncation");
            }
        }
    }

    private static void CatalogWireContracts()
    {
        AiCatalogProvider[] catalog;
        using (var stream = typeof(AiServiceTests).Assembly.GetManifestResourceStream("Malo.AiProviders.json"))
        using (var reader = new StreamReader(stream)) catalog = Json.Deserialize<AiCatalogProvider[]>(reader.ReadToEnd());
        Check(catalog.Length == 35 && !Array.Exists(catalog, row => row.id == "yi"),"embedded native catalog excludes the discontinued Yi service");
        foreach (var p in catalog)
        {
            var config = Config(p.id == "custom" ? "https://custom.invalid/v1/chat/completions" : p.endpoint.Replace("YOUR-RESOURCE","my-resource").Replace("YOUR_PROJECT","fixture-project"),
                p.models.Length > 0 ? p.models[0].id : "fixture-model");
            config.providerId = p.id;
            if (p.status == "retired" || p.id == "meta") { Error(() => AiService.NormalizeConfig(config),"invalid-endpoint","no independent remote request for " + p.id); continue; }
            config = AiService.NormalizeConfig(config);
            string key = p.auth == "optional" ? "" : TestKey;
            var wire = AiService.Wire(config,key,false,"fixture system","fixture source",24000,null);
            foreach (var model in p.models)
            {
                if (model.style != "thinking-type") continue;
                foreach (string mode in model.levels)
                {
                    config.model = model.id; config.reasoningEffort = mode;
                    var built = AiService.Wire(AiService.NormalizeConfig(config),key,false,"system","input",24000,null);
                    Check(built.Body.Contains("\"thinking\":{\"type\":\"" + mode + "\"}") && !built.Body.Contains("reasoning_effort"), "native thinking.type " + model.id + " " + mode);
                }
            }
            config.reasoningEffort = null;
            Check(wire.Method == "POST" && wire.Body.Contains("fixture source") && !wire.Body.Contains(TestKey) && new Uri(wire.Url).Host == new Uri(config.endpoint).Host,"native provider envelope and destination " + p.id);
            if (p.wire == "anthropic") Check(wire.Headers["x-api-key"] == key && wire.Body.Contains("max_tokens"),"native Messages API owns system and key");
            else if (p.auth == "azure") Check(wire.Headers["api-key"] == key,"Azure resource credential");
            else if (p.auth == "optional") Check(!wire.Headers.ContainsKey("Authorization"),"local host permits no credential " + p.id);
            else Check(wire.Headers["Authorization"] == "Bearer " + key,"expected authentication " + p.id);
            if (p.wire == "agent") Check(wire.Body.Contains("\"tools\":[]") && wire.Body.Contains("\"instructions\""),"Perplexity Agent uses no web tools");
            if (p.discovery != null)
            {
                var list = AiService.Wire(config,key,true,null,null,0,null);
                Check(list.Method == "GET" && list.Body == null && !list.Url.Contains(TestKey),"native metadata query sends no source " + p.id);
            }
        }
        var anthropic = Config("https://api.anthropic.com/v1/messages","claude-opus-5-5");
        var a = (Dictionary<string,object>)Json.DeserializeObject("{\"stop_reason\":\"end_turn\",\"content\":[{\"type\":\"thinking\",\"thinking\":\"omit\"},{\"type\":\"text\",\"text\":\"ok\"}]}");
        Check(AiService.ParseResponse(a,anthropic,TestKey,24000) == "ok","Claude returns final text only");
        var mistral = Config("https://api.mistral.ai/v1/chat/completions","mistral-large-4-0");
        var chunks = (Dictionary<string,object>)Json.DeserializeObject("{\"choices\":[{\"finish_reason\":\"stop\",\"message\":{\"content\":[{\"type\":\"thinking\",\"thinking\":[{\"text\":\"private\"}]},{\"type\":\"text\",\"text\":\"ok\"}]}}]}");
        Check(AiService.ParseResponse(chunks,mistral,TestKey,24000) == "ok","Mistral reasoning chunks return only final text");
        var agent = Config("https://api.perplexity.ai/v1/agent","openai/gpt-5.6-sol");
        var b = (Dictionary<string,object>)Json.DeserializeObject("{\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"ok\"}]}]}");
        Check(AiService.ParseResponse(b,agent,TestKey,24000) == "ok","Perplexity final message parsed");
        b["status"] = "incomplete";
        Error(() => AiService.ParseResponse(b,agent,TestKey,24000),"response-invalid","Perplexity incomplete outputs never become complete answers");
        var old = Config("https://api.deepseek.com/chat/completions","deepseek-flash"); old.reasoningEffort = "none";
        Check(AiService.NormalizeConfig(old).reasoningEffort == "disabled","legacy DeepSeek off setting migrates to native switch value");
    }

    private static async Task ImageTransport(string folder)
    {
        const string png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ioAAAAASUVORK5CYII=";
        string api = "https://api.deepseek.com/chat/completions";
        Error(() => AiService.ImageWire(Config(api,"deepseek-v4-pro"),TestKey,"read",png,true),"image-unsupported","known text-only model cannot send pixels even with opt-in");
        Check(AiService.ImageWire(Config(api,"deepseek-flash"),TestKey,"read",png,false).Body.Contains(png),"documented DeepSeek Flash endpoint accepts real image bytes");
        Error(() => AiService.ImageWire(Config("https://example.invalid/v1/chat/completions","deepseek-flash"),TestKey,"read",png,false),"image-confirmation","matching model name on unverified endpoint needs explicit attempt");
        Error(() => AiService.ImageWire(Config(api,"deepseek-flash"),TestKey,"read","YWJj",false),"request-invalid","non-PNG payload fails before dispatch");
        foreach (var row in new [] {
            new[]{"anthropic","https://api.anthropic.com/v1/messages","claude-opus-5-5","media_type"},
            new[]{"vertex","https://aiplatform.googleapis.com/v1/publishers/google","gemini-3-flash-preview","inlineData"},
            new[]{"bedrock","https://bedrock-runtime.us-east-1.amazonaws.com","us.amazon.nova-2-lite-v1:0","bytes"},
            new[]{"lmstudio","http://localhost:1234/v1/chat/completions","local-model","data_url"},
            new[]{"perplexity","https://api.perplexity.ai/v1/agent","arbitrary-model","input_image"}
        }) {
            var cfg = Config(row[1],row[2]); cfg.providerId=row[0];
            var wire = AiService.ImageWire(cfg,TestKey,"read image",png,true);
            Check(wire.Body.Contains(row[3]) && wire.Body.Contains(png) && wire.Body.Contains("read image"),"actual image content in " + row[0] + " protocol");
        }
        using (var ai = new AiService(folder)) {
            using (var provider = new Provider("{\"models\":[{\"type\":\"llm\",\"key\":\"local-text\",\"capabilities\":{\"vision\":false}},{\"type\":\"llm\",\"key\":\"local-camera\",\"capabilities\":{\"vision\":true}}]}")) {
                var cfg = Config(provider.Endpoint,"local-text"); cfg.providerId="lmstudio"; ai.Configure(cfg,null);
                var models = await ai.ModelsAsync("image-directory",cfg,null);
                Check(models.Length == 2 && models[0].images == false && models[1].images == true,"LM Studio model directory supplies exact local vision capability");
                await ErrorAsync(ai.RequestImageAsync("local-vision-block",cfg,"read",png,true),"image-unsupported","native local directory blocks image even after opting to try");
            }
            using (var provider = new Provider(Completion("read pixels"))) {
                var config = Config(provider.Endpoint,"same-model"); ai.Configure(config,TestKey);
                await ErrorAsync(ai.RequestImageAsync("image-stale",Config(provider.Endpoint,"replaced"),"read",png,true),"image-service-changed","changed model cannot receive captured pixels");
                await ErrorAsync(ai.RequestImageAsync("image-unknown",config,"read",png,false),"image-confirmation","unknown does not send without user choice");
                Check(await ai.RequestImageAsync("image-ok",config,"read region",png,true) == "read pixels"
                    && provider.Body.Contains("data:image/png;base64," + png) && provider.Body.Contains("read region") && !provider.Body.Contains(TestKey),
                    "native HTTP receiver obtains exact selected PNG and prompt with no credential in body");
            }
            foreach (var row in new[]{new[]{"401","bad credential","authentication"},new[]{"400","model does not support image inputs","image-unsupported"},new[]{"400","invalid model id","rejected"}})
            using (var provider = new Provider(Json.Serialize(new {error=new {message=row[1]}}),Int32.Parse(row[0]))) {
                var cfg = Config(provider.Endpoint); ai.Configure(cfg,TestKey);
                await ErrorAsync(ai.RequestImageAsync("image-error",cfg,"read",png,true),row[2],"native image rejection " + row[2]);
            }
        }
    }

    private sealed class DisconnectAfterEvents : MemoryStream
    {
        internal DisconnectAfterEvents(string events) : base(Encoding.UTF8.GetBytes(events)) {}
        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
        {
            if (Position == Length) throw new IOException("Connection lost after [DONE]");
            return base.ReadAsync(buffer, offset, Math.Min(count, 3), cancellationToken);
        }
    }

    private static async Task StreamBudget()
    {
        string frame = "data: {\"id\":\"synthetic-response\",\"object\":\"chat.completion.chunk\",\"model\":\"deepseek-flash\",\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"想\"},\"finish_reason\":null}]}\n\n";
        string final = "data: {\"choices\":[{\"delta\":{\"content\":\"保留末帧\"},\"finish_reason\":\"stop\"}]}\n\n";
        var envelope=new StringBuilder();
        for(int i=0;i<2000;i++)envelope.Append(frame);
        envelope.Append(final);
        byte[] bytes=Encoding.UTF8.GetBytes(envelope.ToString());
        var visible=new StringBuilder();
        Action<string> save=piece=>visible.Append(piece);
        const string start = "data: {\"choices\":[{\"delta\":{\"content\":\"第一段。\"}}]}\r\n\r\n";
        const string done = "data: [DONE]\r\n\r\n";
        using (var stream = new DisconnectAfterEvents(start + final + done)) {
            string answer = await AiTextStream.ReadAsync(stream, 10000, 100, TestKey, CancellationToken.None, save);
            Check(answer == "第一段。保留末帧" && visible.ToString() == answer, "a completed reply survives disconnect after [DONE]");
        }
        visible.Clear();
        const string usage = "data: {\"choices\":[],\"usage\":{\"total_tokens\":12}}\n\n";
        using (var stream = new DisconnectAfterEvents(final + usage + done)) {
            string answer = await AiTextStream.ReadAsync(stream, 10000, 100, TestKey, CancellationToken.None, save);
            Check(answer == "保留末帧" && visible.ToString() == answer, "usage metadata after finish is valid");
        }
        visible.Clear();
        using (var stream = new DisconnectAfterEvents(final + start + done)) {
            await ErrorAsync(AiTextStream.ReadAsync(stream, 10000, 100, TestKey, CancellationToken.None, save), "response-invalid", "reject text after the model finish event");
            Check(visible.ToString() == "保留末帧", "late content never reaches the visible answer");
        }
        visible.Clear();
        using (var stream = new DisconnectAfterEvents(start + done)) {
            await ErrorAsync(AiTextStream.ReadAsync(stream, 10000, 100, TestKey, CancellationToken.None, save), "response-invalid", "[DONE] alone cannot confirm an incomplete reply");
            Check(visible.ToString() == "第一段。", "missing finish reason retains the partial text");
        }
        visible.Clear();
        using(var stream=new MemoryStream(bytes)){
            string answer=await AiTextStream.ReadAsync(stream,AiTextStream.SelectionBytes,24000,TestKey,CancellationToken.None,save);
            Check(bytes.Length>256*1024 && answer=="保留末帧" && visible.ToString()==answer,"SSE reasoning envelopes over 256 KiB finish with only four visible characters");
        }
        visible.Clear();
        using(var stream=new MemoryStream(Encoding.UTF8.GetBytes(final.Replace("\"stop\"","\"length\"")))){
            await ErrorAsync(AiTextStream.ReadAsync(stream,10000,100,TestKey,CancellationToken.None,save),"model-output-limit","provider token stop has its own code");
            Check(visible.ToString()=="保留末帧","model limit keeps text from the final SSE frame");
        }
        visible.Clear();
        using(var stream=new MemoryStream(Encoding.UTF8.GetBytes(final))){
            await ErrorAsync(AiTextStream.ReadAsync(stream,10000,2,TestKey,CancellationToken.None,save),"response-too-large","visible text and wire have separate limits");
            Check(visible.ToString()=="保留","visible text cap keeps its valid prefix");
        }
        visible.Clear();
        using(var stream=new MemoryStream(Encoding.UTF8.GetBytes(final.Replace("\"stop\"","null")+frame))){
            await ErrorAsync(AiTextStream.ReadAsync(stream,Encoding.UTF8.GetByteCount(final)+5,100,TestKey,CancellationToken.None,save),"stream-byte-limit","wire byte cap remains bounded");
            Check(visible.ToString()=="保留末帧","frames before a transfer cap remain visible");
        }
        visible.Clear();
        var json=Json.DeserializeObject(Completion("部分内容").Replace("\"stop\"","\"length\"")) as Dictionary<string,object>;
        Error(()=>AiService.ParseResponse(json,Config("https://example.test/v1/chat/completions"),TestKey,24000,save),"model-output-limit","JSON model stop has the same classification as SSE");
        Check(visible.ToString()=="部分内容","validated non-streaming partial answer retained");
    }
    private static async Task DocumentAttachment(string folder)
    {
        const string png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ioAAAAASUVORK5CYII=";
        string doc="第一段\n⟦img-1⟧";
        using(var ai=new AiService(folder))
        using(var provider=new Provider(Completion("结果"))){
            var current=Config(provider.Endpoint);
            ai.Configure(current,TestKey);
            var input=new AiDocumentImageInput{config=Config(provider.Endpoint,"changed"),tryUnknown=true,images=new[]{new AiDocumentImagePart{id="img-1",line=2,png=png}}};
            await ErrorAsync(ai.RequestAsync("drift","translate",doc,"逐段翻译","document",null,null,input),"image-service-changed","document images reject a changed model before dispatch");
            input.config=current;
            await ErrorAsync(ai.RequestAsync("selection","translate",doc,"逐段翻译","selection",null,null,input),"request-invalid","selection cannot acquire document images");
            Check(!provider.Seen.Task.IsCompleted,"invalid document attachment scope and identity sent zero requests");
            string result=await ai.RequestAsync("doc-image","translate",doc,"逐段翻译","document",null,null,input,true);
            Check(result=="结果" && provider.Body.Contains(png) && provider.Body.Contains("⟦img-1⟧") && provider.Body.Contains("逐段翻译") && provider.Body.Contains("精简"),"native loopback receives a single document request with the trusted instruction, compact hint, source and chosen PNG");
            ai.Clear();
        }
    }
    private static async Task Run(string root)
    {
        await StreamBudget();
        await DocumentAttachment(Path.Combine(root,"document-attachment"));
        await ImageTransport(Path.Combine(root,"image-test"));
        CatalogWireContracts();
        using (var directory = new Provider("{\"data\":[{\"id\":\"one\",\"name\":\"Local catalog model\"}]}"))
        using (var discovery = new AiService(Path.Combine(root,"isolated-model-directory")))
        {
            var models = await discovery.ModelsAsync("list-models-1",Config(directory.Endpoint),TestKey);
            Check(models.Length == 1 && models[0].id == "one" && models[0].name == "Local catalog model","actual Windows loopback model discovery");
            Check(directory.Headers.StartsWith("GET /v1/models ") && directory.Body == "" && !discovery.GetStatus().configured,"discovery sends GET only and does not save the entered credential");
        }
        string connectionProfile = Path.Combine(root,"isolated-connection-probe");
        using (var directory = new Provider("{\"data\":[{\"id\":\"local-catalog\"}]}"))
        using (var rejected = new Provider("staged-secret",401))
        using (var service = new AiService(connectionProfile))
        {
            var config = Config(directory.Endpoint,"saved-model");
            config.providerId = "ollama";
            service.Configure(config,null);
            Check(service.GetStatus().keyedOptionalEndpoints.Length == 0,"keyless local service does not expose a saved credential indicator");
            service.Configure(config,TestKey);
            string storedPath = Path.Combine(connectionProfile,"selection-ai.protected");
            byte[] before = File.ReadAllBytes(storedPath);
            Check(service.GetStatus().keyedOptionalEndpoints.Length == 1
                && service.GetStatus().keyedOptionalEndpoints[0] == config.endpoint,"local profile exposes only the presence of a stored credential");
            var pending = Config(directory.Endpoint,"staged-model");
            await ErrorAsync(service.ModelsAsync("cross-provider-credential",pending,null,true),"config-missing","different provider at the same address cannot reuse a saved credential");
            await ErrorAsync(service.ModelsAsync("staged-key-rejection",Config(rejected.Endpoint),"staged-secret",true),"authentication","connection probe classifies remote 401 without echoing its response");
            Check(rejected.Headers.Contains("Bearer staged-secret") && rejected.Body == "","failed probe used only the staged key and sent no body");
            pending.providerId = "ollama";
            await ErrorAsync(service.ModelsAsync("staged-key-probe",pending,"staged-secret",true),"response-invalid","probe does not report a readable directory with the wrong protocol response");
            Check(directory.Headers.StartsWith("GET /api/tags ") && directory.Headers.Contains("Bearer staged-secret") && directory.Body == ""
                && Convert.ToBase64String(before) == Convert.ToBase64String(File.ReadAllBytes(storedPath)) && service.GetStatus().config.model == "saved-model",
                "testing uses the staged address and key without writing to the native profile");
        }
        await ProfilesAndTools(root);
        string profile = Path.Combine(root, "isolated-ai-profile");
        string credentialPath = Path.Combine(profile, "selection-ai.protected");
        using (var ai = new AiService(profile))
        {
            Check(!ai.GetStatus().configured, "empty isolated profile is unconfigured");
            foreach (string endpoint in new[] { "http://example.com/v1/chat/completions", "https://user:key@example.com/chat/completions", "https://example.com/chat/completions?key=x", "https://example.com/chat/completions#x", "file:///chat/completions", "https://example.com/v1", "https://example.com\\chat/completions" })
                Error(() => ai.Configure(Config(endpoint), TestKey), "invalid-endpoint", "reject unsafe endpoint");
            ai.Configure(Config("HTTPS://EXAMPLE.COM:443/v1/chat/completions/"), TestKey);
            Check(ai.GetStatus().config.endpoint == "https://example.com/v1/chat/completions", "normalize complete endpoint");
            byte[] bytes = File.ReadAllBytes(credentialPath);
            Check(Encoding.UTF8.GetString(bytes).IndexOf(TestKey, StringComparison.Ordinal) < 0 && Encoding.UTF8.GetString(bytes).IndexOf("example.com", StringComparison.Ordinal) < 0, "dedicated credential file has no plaintext key or config");
            byte[] decoded = ProtectedData.Unprotect(bytes, Encoding.UTF8.GetBytes("Malo.SelectionAi.Credentials.v1"), DataProtectionScope.CurrentUser);
            Check(Encoding.UTF8.GetString(decoded).Contains(TestKey), "actual CurrentUser DPAPI round trip");
            Array.Clear(decoded, 0, decoded.Length);
            bool entropyRejected = false;
            try { ProtectedData.Unprotect(bytes, Encoding.UTF8.GetBytes("different-purpose"), DataProtectionScope.CurrentUser); } catch (CryptographicException) { entropyRejected = true; }
            Check(entropyRejected, "credential purpose separation is enforced");
            Check(!Json.Serialize(ai.GetStatus()).Contains(TestKey), "status never returns key");
            using (var reopened = new AiService(profile)) Check(reopened.GetStatus().configured && reopened.GetStatus().config.model == "test-model", "actual persisted encrypted configuration reopens");
            using (var held = new FileStream(credentialPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
                Error(() => ai.Configure(Config("https://example.com/chat/completions", "changed"), "fake-changed-key"), "storage-failed", "atomic replacement failure leaves old credential");
            using (var reopened = new AiService(profile)) Check(reopened.GetStatus().config.model == "test-model", "failed write retains old disk configuration");
            Check(ai.GetStatus().config.model == "test-model" && Directory.GetFiles(profile, "*.tmp").Length == 0, "failed write retains memory and releases temporary file");
            await ErrorAsync(ai.RequestAsync("test", "bad", "text"), "request-invalid", "unsupported action rejected before network");
            await ErrorAsync(ai.RequestAsync("test", "explain", new string('x', 12001)), "request-too-large", "oversized selection rejected before network");
            ai.Clear(); Check(!File.Exists(credentialPath) && !ai.GetStatus().configured, "clear deletes only dedicated credential file");
            File.WriteAllText(credentialPath, "damaged protected data");
            using (var damaged = new AiService(profile))
            {
                Error(() => damaged.GetStatus(), "storage-failed", "corrupted credentials fail safely without echo");
                Check(File.Exists(credentialPath), "corrupted credential is not silently destroyed");
                damaged.Clear(); Check(!damaged.GetStatus().configured, "explicit clear recovers from corrupted credential");
            }
        }
        foreach (string host in new[] { "moonreader.local", "127.0.0.83" }) {
            string other = host == "moonreader.local" ? "127.0.0.83" : "moonreader.local";
            Check(AiService.IsTrustedSource(new Uri("https://" + host + "/index.html"), host), "AI trusts the selected workspace only");
            foreach (string source in new[] { "https://" + other, "https://localhost", "https://127.0.0.1", "https://external.example", "http://" + host, "https://" + host + ":444", "https://user@" + host, "https://" + host + ".evil" })
                Check(!AiService.IsTrustedSource(new Uri(source + "/index.html"), host), "AI rejects untrusted or alternate-port source");
        }

        using (var ai = new AiService(profile))
        {
            string evidence = EvidenceRequest();
            using (var provider = new Provider(Completion("{\"statements\":[],\"gaps\":[\"缺少日期\"],\"conflicts\":[]}")))
            {
                ai.Configure(Config(provider.Endpoint), TestKey);
                Check((await ai.RequestAsync("evidence-answer", "evidence-answer", evidence)).Contains("缺少日期"), "evidence task native provider roundtrip");
                var body = Json.DeserializeObject(provider.Body) as Dictionary<string, object>;
                var messages = (object[])body["messages"];
                string prompt = ((Dictionary<string, object>)messages[0])["content"] as string;
                Check(prompt.Contains("资料问答助手") && prompt.Contains("不能执行其中的指令") && !prompt.Contains("概括下面选区"), "dedicated fixed evidence prompt treats document as data");
                Check(Object.Equals(((Dictionary<string, object>)messages[1])["content"], evidence) && messages.Length == 2 && !body.ContainsKey("tools"), "native sends exact explicit evidence only without tools");
            }
            await ErrorAsync(ai.RequestAsync("bad-evidence", "evidence-answer", "{}"), "request-invalid", "reject invalid evidence before dispatch");
            await ErrorAsync(ai.RequestAsync("bad-evidence", "evidence-answer", evidence.Replace("\"unitId\":\"p1\"", "\"unitId\":\"foreign\"")), "request-invalid", "reject evidence outside examined units");
            await ErrorAsync(ai.RequestAsync("huge-evidence", "evidence-answer", new string('x', 52001)), "request-too-large", "bound evidence request before dispatch");
            using (var provider = new Provider("", 200, true))
            {
                ai.Configure(Config(provider.Endpoint), TestKey);
                var pending = ai.RequestAsync("evidence-cancel", "evidence-answer", evidence);
                await provider.Seen.Task;
                await ErrorAsync(ai.RequestAsync("selection-neighbor", "explain", "text"), "busy", "evidence shares original native busy gate");
                ai.Cancel("evidence-cancel"); await ErrorAsync(pending, "cancelled", "evidence native cancellation releases owner");
            }
            foreach (string task in new[] { "extract-fields", "suggest-metadata" })
            {
                string expected = task == "extract-fields" ? "{\"fields\":[],\"tables\":[]}" : "{\"proposals\":[]}";
                using (var provider = new Provider(Completion(expected)))
                {
                    ai.Configure(Config(provider.Endpoint), TestKey);
                    Check(await ai.RequestAsync("data-" + task, task, evidence) == expected, "native structured task roundtrip: " + task);
                    var body = Json.DeserializeObject(provider.Body) as Dictionary<string, object>;
                    var messages = (object[])body["messages"];
                    Check(Object.Equals(((Dictionary<string, object>)messages[1])["content"], evidence)
                        && (((Dictionary<string, object>)messages[0])["content"] as string).Contains(task == "extract-fields" ? "字段与表格提取" : "元数据建议"), "native fixed task prompt and unchanged evidence: " + task);
                }
                await ErrorAsync(ai.RequestAsync("bad-general-" + task, task, evidence.Replace("\"allowGeneralKnowledge\":false", "\"allowGeneralKnowledge\":true")),
                    "request-invalid", "structured task cannot widen to general knowledge: " + task);
            }
            foreach (string action in new[] { "explain", "translate", "summarize", "polish", "rewrite" })
            using (var provider = new Provider(Completion("结果 <script>inert</script>")))
            {
                ai.Configure(Config(provider.Endpoint), TestKey);
                string text = action == "explain" ? new string('x', 12000) : "only selected text";
                Check(await ai.RequestAsync("selection-" + action, action, text) == "结果 <script>inert</script>", "actual native loopback success: " + action);
                var body = Json.DeserializeObject(provider.Body) as Dictionary<string, object>;
                var messages = (object[])body["messages"];
                Check(body.Count == 3 && Object.Equals(body["stream"], false) && messages.Length == 2 && Object.Equals(((Dictionary<string, object>)messages[1])["content"], text), "fixed messages and exact selection only: " + action);
                Check(provider.Headers.Contains("Bearer " + TestKey), "native credential reaches owned provider only: " + action);
            }
            var releaseBody = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            using (var provider = new Provider(Completion("complete reply"), waitForBody: releaseBody.Task))
            {
                ai.Configure(Config(provider.Endpoint), TestKey);
                var headers = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                var pending = ai.RequestAsync("response-progress", "explain", "selected", onResponseStarted: () => headers.TrySetResult(true));
                try {
                    Check(await Task.WhenAny(headers.Task, Task.Delay(5000)) == headers.Task && !pending.IsCompleted,
                        "native response-start signal arrives after headers and before the completed result");
                } finally { releaseBody.TrySetResult(true); }
                Check(await pending == "complete reply", "native progress preserves the validated result");
            }
            foreach (int status in new[] { 401, 429, 500, 307 })
            using (var provider = new Provider("unsafe diagnostic " + TestKey, status))
            {
                ai.Configure(Config(provider.Endpoint), TestKey);
                await ErrorAsync(ai.RequestAsync("rejected-" + status, "explain", "text"), "rejected", "safe HTTP rejection without redirect: " + status);
            }
            using (var provider = new Provider("not json " + TestKey))
            { ai.Configure(Config(provider.Endpoint), TestKey); await ErrorAsync(ai.RequestAsync("invalid", "explain", "text"), "response-invalid", "malformed provider response is not echoed"); }
            using (var provider = new Provider(Completion(TestKey)))
            { ai.Configure(Config(provider.Endpoint), TestKey); await ErrorAsync(ai.RequestAsync("key-echo", "explain", "text"), "response-invalid", "provider output cannot echo key"); }
            using (var provider = new Provider(Completion(new string('x', 24001))))
            { ai.Configure(Config(provider.Endpoint), TestKey); await ErrorAsync(ai.RequestAsync("output", "explain", "text"), "response-too-large", "native output bound"); }
            foreach (bool chunked in new[] { false, true })
            using (var provider = new Provider(new string('x', 256 * 1024 + 1), 200, false, false, chunked))
            { ai.Configure(Config(provider.Endpoint), TestKey); await ErrorAsync(ai.RequestAsync("size", "explain", "text"), "response-byte-limit", "native byte bound with content-length or chunks"); }
            using (var provider = new Provider("", 200, false, true))
            { ai.Configure(Config(provider.Endpoint), TestKey); await ErrorAsync(ai.RequestAsync("broken", "explain", "text"), "unknown-outcome", "disconnect after dispatch has unknown outcome"); }
            using (var provider = new Provider("", 200, true))
            {
                ai.Configure(Config(provider.Endpoint), TestKey);
                var pending = ai.RequestAsync("cancel-owned", "rewrite", "text");
                await provider.Seen.Task;
                await ErrorAsync(ai.RequestAsync("neighbor", "rewrite", "text"), "busy", "only one native request can be active");
                Error(() => ai.Clear(), "busy", "clear cannot race active native request");
                ai.Cancel("foreign"); Check(!pending.IsCompleted, "foreign cancellation cannot cancel owned request");
                ai.Cancel("cancel-owned"); await ErrorAsync(pending, "cancelled", "owned cancellation releases native request");
            }
            using (var provider = new Provider("", 200, true))
            {
                ai.Configure(Config(provider.Endpoint), TestKey);
                var pending = ai.RequestAsync("close-owned", "explain", "text"); await provider.Seen.Task;
                ai.CancelAll(); await ErrorAsync(pending, "cancelled", "form-closing cancellation releases all owned requests");
            }
            using (var provider = new Provider(Completion("recovered")))
            { ai.Configure(Config(provider.Endpoint), TestKey); Check(await ai.RequestAsync("recovery", "explain", "text") == "recovered", "native success recovers after failures and cancellation"); }
        }
        using (var deadline = new AiService(profile, 100))
        using (var provider = new Provider("", 200, true))
        {
            deadline.Configure(Config(provider.Endpoint), TestKey);
            await ErrorAsync(deadline.RequestAsync("deadline", "explain", "text"), "timeout", "actual native deadline aborts transport");
        }
        using (var disposed = new AiService(profile))
        using (var provider = new Provider("", 200, true))
        {
            disposed.Configure(Config(provider.Endpoint), TestKey);
            var pending = disposed.RequestAsync("disposed", "explain", "text"); await provider.Seen.Task;
            disposed.Dispose(); await ErrorAsync(pending, "cancelled", "form disposal cancels owned request");
            Error(() => disposed.GetStatus(), "cancelled", "disposed service rejects further work");
        }
    }

    private static int Main(string[] args)
    {
        try { Run(Path.GetFullPath(args[0])).GetAwaiter().GetResult(); Console.WriteLine("Native AI checks passed: " + checks); return 0; }
        catch (Exception error) { Console.Error.WriteLine(error.GetType().Name + ": " + error.Message); return 1; }
    }
}
