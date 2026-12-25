import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { FindContext as FindContextValue } from './workspace-find-types';

export const FindContext = createContext<FindContextValue | null>(null);
export const useWorkspaceFind = () => useContext(FindContext);
export const LibraryLookupContext=createContext<((query:string)=>void)|null>(null);
export const FindBarContext = createContext<ReactNode>(null);
export const RangeFindContext = createContext<{
  query: string;
  request?: { sourceId: string; byteVersion: string; query: string };
  consume: () => void;
} | null>(null);
