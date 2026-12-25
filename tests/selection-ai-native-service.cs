using System;
using System.IO;
using System.Threading.Tasks;

// A smoke check that the independently controllable fixture works with the real
// Windows transport. Existing AiServiceTests remain the behavioral evidence.
internal static class SelectionAiNativeFixtureSmoke
{
    private static async Task Run(string endpoint, string isolatedProfile)
    {
        if (Directory.Exists(isolatedProfile)) throw new Exception("Fixture profile must be new.");
        using (var ai = new AiService(isolatedProfile))
        {
            ai.Configure(new AiServiceConfig { endpoint = endpoint, model = "malo-native-fixture" }, "malo-native-fixture-key");
            string result = await ai.RequestAsync("fixture-smoke", "polish", "相同文本😀。");
            if (result != "改写后的文字😀。") throw new Exception("Synthetic provider result differed.");
            ai.Clear();
            if (File.Exists(Path.Combine(isolatedProfile, "selection-ai.protected"))) throw new Exception("Synthetic credential was not removed.");
            Console.WriteLine("PASS: real Windows AiService reaches the controllable loopback fixture with the synthetic selection.");
            Console.WriteLine("PASS: fake credential removed from the owned isolated profile.");
        }
    }
    private static int Main(string[] args)
    {
        try { Run(args[0], Path.GetFullPath(args[1])).GetAwaiter().GetResult(); return 0; }
        catch (Exception error) { Console.Error.WriteLine(error.GetType().Name + ": " + error.Message); return 1; }
    }
}
