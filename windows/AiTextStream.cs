using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal static class AiTextStream
{
    internal const int SelectionBytes = 16 * 1024 * 1024, DocumentBytes = 64 * 1024 * 1024;
    private const int MaxEventChars = 1024 * 1024;
    private static object Field(object obj, string name)
    {
        var row = obj as Dictionary<string,object>;
        object value;
        return row != null && row.TryGetValue(name, out value) ? value : null;
    }

    internal static async Task<string> ReadAsync(Stream input, int bytesLimit, int textLimit, string key, CancellationToken cancel, Action<string> publish)
    {
        var json = new JavaScriptSerializer { MaxJsonLength = bytesLimit };
        var decoder = new UTF8Encoding(false, true).GetDecoder();
        var answer = new StringBuilder();
        var line = new StringBuilder();
        var fields = new List<string>();
        int received = 0, published = 0, eventChars = 0;
        bool finished = false, terminatorSeen = false;
        Action emit = () => {
            if (fields.Count == 0) return;
            string data = String.Join("\n", fields);
            fields.Clear();
            eventChars=0;
            if (data == "[DONE]") {
                // End transport reads promptly. Only a model finish reason confirms the answer.
                terminatorSeen = true;
                return;
            }
            object item;
            try { item = json.DeserializeObject(data); } catch { throw new AiServiceError("response-invalid"); }
            if (Field(item,"error") != null || (string)Field(item,"type") == "error") throw new AiServiceError("response-invalid");
            var choices = Field(item,"choices") as object[];
            object first = null;
            if (choices != null) foreach (var c in choices) if (Convert.ToInt32(Field(c,"index")) == 0) { first=c; break; }
            var delta = Field(item,"delta");
            string end = Field(first,"finish_reason") as string ?? Field(delta,"stop_reason") as string;
            bool truncated = end=="length" || end=="max_tokens";
            if (end!=null && !truncated && end!="stop" && end!="end_turn" && end!="stop_sequence") throw new AiServiceError("response-invalid");
            string text = Field(Field(first,"delta"),"content") as string;
            if (text == null && (string)Field(delta,"type") == "text_delta") text = Field(delta,"text") as string;
            if (!String.IsNullOrEmpty(text)) {
                // Usage events may follow a finish reason, but the answer is sealed.
                if (finished) throw new AiServiceError("response-invalid");
                int take = Math.Min(text.Length,textLimit-answer.Length);
                answer.Append(text,0,take);
                int safe=answer.Length;
                if (!String.IsNullOrEmpty(key)) {
                    string tail = answer.ToString(published, answer.Length - published);
                    if (tail.IndexOf(key,StringComparison.Ordinal) >= 0) throw new AiServiceError("response-invalid");
                    for (int k=Math.Min(key.Length-1,tail.Length); k>0; k--)
                        if (String.CompareOrdinal(tail,tail.Length-k,key,0,k)==0) { safe-=k; break; }
                }
                if(safe>0 && Char.IsHighSurrogate(answer[safe-1]))safe--;
                if(safe>published){publish(answer.ToString(published,safe-published));published=safe;}
                if(take<text.Length)throw new AiServiceError("response-too-large");
            }
            if(truncated)throw new AiServiceError("model-output-limit");
            if(end!=null)finished=true;
        };
        Action finishLine = () => {
            if(line.Length>MaxEventChars)throw new AiServiceError("stream-byte-limit");
            var value = line.ToString().TrimEnd('\r');
            line.Clear();
            if (value.Length==0) emit();
            else if (value.StartsWith("data:",StringComparison.Ordinal)) {
                eventChars+=value.Length;
                if(eventChars>MaxEventChars)throw new AiServiceError("stream-byte-limit");
                fields.Add(value.Substring(value.Length>5 && value[5]==' ' ? 6 : 5));
            }
        };
        var bytes = new byte[8192];
        var chars = new char[8194];
        for (;;) {
            int n = await input.ReadAsync(bytes,0,bytes.Length,cancel).ConfigureAwait(false);
            cancel.ThrowIfCancellationRequested();
            int take=Math.Min(n,bytesLimit-received);
            received+=take;
            int count=decoder.GetChars(bytes,0,take,chars,0,n==0);
            for (int i=0;i<count && !terminatorSeen;i++) { if (chars[i]=='\n') finishLine(); else line.Append(chars[i]); }
            if(take<n || line.Length>MaxEventChars)throw new AiServiceError("stream-byte-limit");
            if (n==0 || terminatorSeen) break;
        }
        if (line.Length>0) finishLine();
        emit();
        if (!finished || String.IsNullOrWhiteSpace(answer.ToString())) throw new AiServiceError("response-invalid");
        if (published<answer.Length) publish(answer.ToString(published,answer.Length-published));
        return answer.ToString();
    }
}
