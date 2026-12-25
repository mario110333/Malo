import { createContext, useContext } from 'react';
export type SpaceText = (
  value: string,
  params?: Record<string, string | number>,
) => string;
export const SpaceLanguage = createContext<SpaceText>((value) => value);
export function useSpaceText() {
  return useContext(SpaceLanguage);
}
