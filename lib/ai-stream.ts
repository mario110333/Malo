// Each token may travel in its own JSON envelope, including private reasoning.
// Parse incrementally; bound both one unfinished event and the whole transfer.
export const AI_SELECTION_STREAM_BYTES = 16 * 1024 * 1024;
export const AI_DOCUMENT_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_EVENT_CHARS = 1024 * 1024;
/** Read assistant text only. A closed connection without the model's finish event is incomplete. */
export async function readAiStream(
  body: ReadableStream<Uint8Array>,
  key: string,
  limit: number,
  byteLimit: number,
  progress: (text: string) => void,
): Promise<string> {
  const reader = body.getReader(),
    decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '',
    answer = '',
    bytes = 0,
    finished = false,
    terminatorSeen = false,
    published = 0,
    fields: string[] = [], eventChars = 0;
  const fail = (code: string): never => {
    throw Object.assign(new Error(code), { code });
  };
  function emitEvent() {
    if (!fields.length) return;
    const payload = fields.join('\n');
    fields = [];
    eventChars = 0;
    if (payload === '[DONE]') {
      // End transport reads promptly. Only a model finish reason confirms the answer.
      terminatorSeen = true;
      return;
    }
    const message = JSON.parse(payload);
    if (message.error || message.type === 'error') fail('response-invalid');
    const choice = message.choices?.find(
      (item: { index?: number }) => !item.index,
    );
    const end = choice?.finish_reason ?? message.delta?.stop_reason;
    const truncated = end === 'length' || end === 'max_tokens';
    if (end && !truncated && !['stop','end_turn','stop_sequence'].includes(end)) fail('response-invalid');
    const delta =
      choice?.delta?.content ??
      (message.delta?.type === 'text_delta' ? message.delta.text : undefined);
    if(typeof delta==='string' && delta){
      // Usage can follow the model's finish event, but no further answer text.
      if (finished) fail('response-invalid');
      const remaining=limit-answer.length;
      const clipped=delta.length>remaining;
      answer+=clipped?delta.slice(0,remaining):delta;
      if (key && answer.indexOf(key, Math.max(0, published - key.length)) >= 0) fail('response-invalid');
      let safe=answer.length;
      // A credential or a UTF-16 surrogate pair may straddle two deltas.
      for(let n=Math.min(key.length-1,answer.length-published);n>0;n--){
        if(answer.endsWith(key.slice(0,n))){safe-=n;break;}
      }
      if (safe && /[\uD800-\uDBFF]/u.test(answer.charAt(safe-1)))safe--;
      if(safe>published){progress(answer.slice(published,safe));published=safe;}
      if(clipped)fail('response-too-large');
    }
    if(truncated)fail('model-output-limit');
    if(end)finished=true;
  }
  function line(value: string) {
    if (value.endsWith('\r')) value = value.slice(0, -1);
    if (!value) emitEvent();
    else if (value.startsWith('data:')){
      eventChars+=value.length;
      if(eventChars>MAX_EVENT_CHARS)fail('stream-byte-limit');
      fields.push(value.slice(5).replace(/^ /, ''));
    }
  }
  try {
    while (!terminatorSeen) {
      const chunk = await reader.read();
      if (chunk.done) {
        buffer += decoder.decode();
        if (buffer) line(buffer);
        emitEvent();
        break;
      }
      const available=byteLimit-bytes;
      bytes+=chunk.value.length;
      buffer+=decoder.decode(chunk.value.subarray(0,available),{stream:true});
      let end: number, start=0;
      while (!terminatorSeen && (end = buffer.indexOf('\n',start)) >= 0) {
        if(end-start>MAX_EVENT_CHARS)fail('stream-byte-limit');
        line(buffer.slice(start,end));
        start=end+1;
      }
      buffer=buffer.slice(start);
      if(buffer.length>MAX_EVENT_CHARS || bytes>byteLimit)fail('stream-byte-limit');
    }
    if (!finished || !answer.trim()) fail('response-invalid');
    if (published < answer.length) progress(answer.slice(published));
    return answer;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
