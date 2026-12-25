import type { ReactNode } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import type { LibraryFolder } from '@/lib/library-workspace';
import type { Position } from '@/lib/reader-storage';
import type { MatchOptions, SearchMatch } from '@/lib/compact-search';
import type { BodyTextIndex } from '@/lib/dom-find-text';
import type { StoredReadingAnchor } from '@/lib/reading-anchor';

export type ObjectKind = 'body' | 'source' | 'original';
export type FindSide = 'single' | 'left' | 'right';
export type FindLocation = {
  version: string;
  offset: number;
  quote: string;
  top: number;
  anchor?: StoredReadingAnchor;
  page?: number;
  viewport?: { width: number; scrollTop: number; font: string; lineHeight: number };
};
type ReturnAdapter = {
  view?: () => HTMLElement | null;
  capture?: () => FindLocation | null;
  restore?: (location: FindLocation) => boolean;
  coverage?: string;
  pending?: boolean;
};
export type Session = {
  query: string;
  options: MatchOptions;
  object: ObjectKind;
};
export type SourceFindAdapter = ReturnAdapter & {
  revision: () => number;
  text: () => string;
  anchor: () => number;
  highlight: (matches: SearchMatch[], current: SearchMatch | null) => void;
  reveal: (match: SearchMatch, recordReturn?: boolean) => void;
  replace: (
    matches: SearchMatch[],
    replacement: string,
    regexp: boolean,
    expectedText: string,
  ) => boolean;
  selection: () => string;
};
export type BodyAdapter = ReturnAdapter & {
  text: () => string;
  anchor: () => number;
  chapters: () => BodyTextIndex['chapters'];
  highlight: (matches: SearchMatch[], current: SearchMatch | null) => void;
  reveal: (match: SearchMatch, recordReturn?: boolean) => void;
  /** Structured drafts preview and approve a captured operation before editing. */
  requestReplace?: SourceFindAdapter['replace'];
  replacementUnavailable?: string;
};
export type FindContext = {
  register: (
    id: string,
    object: ObjectKind,
    adapter: BodyAdapter | SourceFindAdapter,
  ) => () => void;
  refresh: () => void;
  open: (id?: string, object?: ObjectKind, selection?: string, origin?: HTMLElement) => void;
  side: FindSide;
  close: () => void;
  focusedId: string;
  sharedId?: string;
  expanded: boolean;
  object: ObjectKind;
};

export type CurrentFindMatch = { id: string; index: number; from?: number };
export type WorkspaceProps = {
  docs: ReaderDocument[];
  libraryScopeKey?: string;
  folders: LibraryFolder[];
  positions: Record<string, Position>;
  currentId: string;
  currentSide?: FindSide;
  leftId?: string;
  rightId?: string;
  leftViewId?: string;
  rightViewId?: string;
  compare: boolean;
  floating?: boolean;
  t: (key: string) => string;
  children: ReactNode;
  onOpenDocument: (id: string, side?: 'single' | 'left' | 'right') => Promise<boolean>;
  onLoadLibrary?: (
    signal: AbortSignal,
    selectedIds?: ReadonlySet<string>,
  ) => Promise<{ failed: string[]; failedIds?:string[] } | undefined>;
};
