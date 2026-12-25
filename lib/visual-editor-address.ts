export const safeAddress = (value: string) =>
  value.trim() &&
  !/^(?:javascript|vbscript|data):/i.test(value.trim()) &&
  !value.split('').some((char) => char.charCodeAt(0) < 32);
// Embedded raster images are supported by the reader; link URLs still reject data.
export const safeImageAddress = (value: string) =>
  safeAddress(value) ||
  /^data:image\/(?:png|gif|jpeg|webp);base64,[a-z0-9+/]+={0,2}$/i.test(value);
