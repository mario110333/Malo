import { useState } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import type { Annotation } from '@/lib/annotations';
import type { ExportParameters } from '@/lib/export-snapshot';
import { emptyWorkspace, type LibraryWorkspace } from '@/lib/library-workspace';
import { ReaderStorage, type Mark, type Position } from '@/lib/reader-storage';

/** One state authority for the persisted library; window and pane UI stays outside. */
export function useReaderLibraryState() {
  const [storage] = useState(() => new ReaderStorage());
  const [docs, setDocs] = useState<ReaderDocument[]>([]);
  const [workspace, setWorkspace] = useState<LibraryWorkspace>(emptyWorkspace);
  const [positions, setPositions] = useState<Record<string, Position>>({});
  const [marks, setMarks] = useState<Mark[]>([]);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [lastSuccessfulOutput,setLastSuccessfulOutput]=useState<ExportParameters>();
  return {
    storage,
    docs,
    setDocs,
    workspace,
    setWorkspace,
    positions,
    setPositions,
    marks,
    setMarks,
    annotations,
    setAnnotations,
    lastSuccessfulOutput,
    setLastSuccessfulOutput,
  };
}
