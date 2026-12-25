import { LOCAL_OCR_ASSET_BASE } from './document-enhancement';
import { createLocalOcrClient } from './local-ocr-client';

export async function recognizeImageText(image:Blob, signal:AbortSignal) {
  signal.throwIfAborted();
  const client=createLocalOcrClient({assetBase:LOCAL_OCR_ASSET_BASE});
  try {
    const {text}=await client.recognize(image,signal);
    signal.throwIfAborted();
    return text;
  } finally {
    await client.close();
  }
}
