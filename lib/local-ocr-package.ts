// Pinned A-stage package: importing this manifest does not load OCR resources.
// B1 must supply a versioned, immutable same-origin asset directory and retain
// the package's upstream licenses. This is not a download/install manager.
import type { RecognitionTaskSpec } from './recognition-task-store';

export const LOCAL_OCR_ADAPTER_VERSION = '7.0.0';
export const LOCAL_OCR_MODEL_VERSION = '3eacae0294e66893c69d7a20f447e3c09e29bf2878d6e9b95a8082d7327fa099';
export const LOCAL_OCR_LANGUAGES = ['eng', 'chi_sim'] as const;
export type LocalOcrLanguage = 'eng' | 'chi_sim' | 'eng+chi_sim';
// A setup failure is shared by the selected range. Retrying the same broken
// initialization automatically for every remaining page can multiply a timeout.
export class LocalOcrPreparationError extends Error {}
export function localOcrLanguages(language: LocalOcrLanguage = 'eng+chi_sim'): readonly ('eng' | 'chi_sim')[] {
  if (language === 'eng') return ['eng'];
  if (language === 'chi_sim') return ['chi_sim'];
  if (language === 'eng+chi_sim') return LOCAL_OCR_LANGUAGES;
  throw new Error('invalid-local-ocr-language');
}
// Fresh metadata for the installed basic engines. Reading it does not prepare
// OCR/PDF resources or change an existing task's saved engine/cache identity.
export function basicRecognitionEngines(pdf: boolean): RecognitionTaskSpec['engines'] {
  return {
    ocr: { id: 'tesseract-wasm', version: `${LOCAL_OCR_ADAPTER_VERSION}/5.1.0-288-g2a9c1`, modelVersion: LOCAL_OCR_MODEL_VERSION },
    ...(pdf ? { digitalText: { id: 'pdfjs-digital-text', version: '6.4.299', modelVersion: 'horizontal-single-column-v1' } } : {}),
  };
}
export const LOCAL_OCR_RESOURCES = [
  { path: 'js/worker.min.js', bytes: 111307, sha256: '576b7df7e3393e137e51849357c9adb53fe7ac1bb69bfa06cf3d61520f182c6d' },
  { path: 'core/tesseract-core-lstm.wasm.js', bytes: 3896484, sha256: 'eef5f8b2f8e20e150680b20adaec4a60babafee3adbe8a94583c81fee46e8680' },
  { path: 'core/tesseract-core-simd-lstm.wasm.js', bytes: 3899472, sha256: 'c58b46a4c796c0b8afccf77591d5b875b6896b45d402bbce8caa6f5362447b38' },
  { path: 'core/tesseract-core-relaxedsimd-lstm.wasm.js', bytes: 3905767, sha256: '861a536cf9ef8e63cb644d57bab39c388f37f7d6b6f60024b741c5f6b39a59b3' },
  { path: 'lang/eng.traineddata', bytes: 4113088, sha256: '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2' },
  { path: 'lang/chi_sim.traineddata', bytes: 2469156, sha256: 'a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730' },
] as const;
