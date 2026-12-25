import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { ReaderDocument } from '@/lib/documents';
import type { ReaderStorage } from '@/lib/reader-storage';
import {
  draftSnapshots,
  type DraftResource,
  type DraftSnapshot,
} from '@/lib/structured-draft-store';
import type { OriginalSource } from '@/lib/original-source';
import { createOriginalSourceSession } from '@/lib/original-source-session';
import {
  sourceVersionKey,
  type StructuredWorkspaceState,
} from '@/lib/structured-workspace-state';
import { createStructuredEditorSession } from '@/lib/structured-editor-session';
import { StructuredProofreadingWorkspace } from './structured-proofreading-workspace';
import { showingOriginal } from '@/lib/document-intake-kind';
import { LoadingIndicator } from './loading-indicator';
import type { SourceRegion, SourceVersion } from '@/lib/document-intelligence';
import { retainedLibrarySources } from '@/lib/library-structured';
import type { StructuredVersion } from '@/lib/structured-version-diff';

export function StructuredLibraryWorkspace(props: {
  doc: ReaderDocument;
  storage: ReaderStorage;
  tools: HTMLDivElement | null;
  inspecting?:boolean;
  saveControl: React.ReactNode;
  onRecognize?: (pageIndex:number) => void;
  locked: boolean;
  t: (key: string) => string;
  onChange: (snapshot: DraftSnapshot) => void;
  onSave: () => Promise<void>;
  bodyStyle: CSSProperties;
  onRecognizeRegion?: (pageIndex: number, region: SourceRegion) => void;
  onViewChange: (view: StructuredWorkspaceState) => void;
  onManageSource?: (sourceId?: string) => void;
  onImportComplex?: () => void;
  onRestoreVersion?: (version: StructuredVersion) => Promise<void>;
}) {
  const snapshot = (props.doc.structured!.working ??
    props.doc.structured!.saved)!;
  const [initial] = useState(() => ({ doc: props.doc, snapshot }));
  const sources = retainedLibrarySources(props.doc);
  const resourceKey = [
    ...new Set(
      draftSnapshots(props.doc.structured).flatMap(value => value.resourceIds),
    ),
  ]
    .sort()
    .join('\0');
  const [session] = useState(() =>
    createStructuredEditorSession(snapshot.content),
  );
  const [sourceSession] = useState(createOriginalSourceSession);
  const [sourceVersion, setSourceVersion] = useState<SourceVersion | null>(
    () =>
      retainedLibrarySources(initial.doc).find(
        (source) =>
          props.doc.structuredView?.source &&
          sourceVersionKey(source) ===
            sourceVersionKey(props.doc.structuredView.source),
      ) ??
      retainedLibrarySources(initial.doc)[0] ??
      null,
  );
  const [sourceAttempt, retrySource] = useReducer((value) => value + 1, 0);
  const [original, setOriginal] = useState<{
    key: string;
    value: OriginalSource | null;
    error: string;
  } | null>(null);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const [data, update] = useReducer(
    (
      _previous: {
        resources: DraftResource[];
        error: string;
      } | null,
      next: {
        resources: DraftResource[];
        error: string;
      },
    ) => next,
    null,
  );
  useEffect(() => {
    const controller = new AbortController();
    let release: (() => void) | undefined;
    let resources: DraftResource[] = [];
    void (async () => {
      try {
        resources = await props.storage.resourcesFor({
          imported: [latest.current.doc],
        });
        controller.signal.throwIfAborted();
        release = props.storage.protectResources(
          resources.map((resource) => resource.id),
        );
        if (!controller.signal.aborted) update({ resources, error: '' });
      } catch {
        if (!controller.signal.aborted)
          update({
            resources,
            error: latest.current.t(
              '原件准备失败，校订稿和资源仍保留。请重新打开资料。',
            ),
          });
      }
    })();
    return () => {
      controller.abort();
      release?.();
    };
    // Refresh the registry after an explicit new-original commit. Ordinary
    // typing keeps the same editor session and does not reopen source workers.
  }, [props.storage, resourceKey]);
  useEffect(() => {
    if (!data || !sourceVersion) return;
    let current = true;
    const key = sourceVersionKey(sourceVersion),
      stored = retainedLibrarySources(latest.current.doc).find(
        (source) => sourceVersionKey(source) === key,
      );
    const resource = data.resources.find(
      (item) => item.id === stored?.resourceId,
    );
    void (async () => {
      try {
        if (!resource) throw new Error('missing-draft-resource');
        if (current) setOriginal({ key, value: null, error: '' });
        const value = await sourceSession.open(
          resource.bytes,
          sourceVersion,
          latest.current.doc.name,
        );
        if (current && value) setOriginal({ key, value, error: '' });
      } catch {
        if (current)
          setOriginal({
            key,
            value: null,
            error: latest.current.t(
              '原件准备失败，稿件和关联仍保留。可重试或切换来源。',
            ),
          });
      }
    })();
    return () => {
      current = false;
      void sourceSession.close();
    };
  }, [data, sourceVersion, sourceAttempt, sourceSession]);
  if (!data)
    return (
      <LoadingIndicator
        pending
        label={props.t('正在准备校订资料…')}
        scopeKey={props.doc.id}
      />
    );
  return (
    <>
      {data.error && (
        <p className="editor-error" role="alert">
          {data.error}
        </p>
      )}
      <StructuredProofreadingWorkspace
        embedded tools={props.tools} saveControl={props.saveControl} onRecognize={props.onRecognize}
        name={props.doc.name}
        snapshot={snapshot}
        session={session}
        resources={data.resources}
        originals={
          original?.value &&
          sourceVersion &&
          original.key === sourceVersionKey(sourceVersion)
            ? [original.value]
            : []
        }
        sourceEntries={sources.map((source, index) => ({
          version: source,
          label: `${props.t('原件')} ${index + 1} · ${data.resources.find((item) => item.id === source.resourceId)?.mediaType === 'application/pdf' ? 'PDF' : props.t('图片')}`,
        }))}
        sourcePending={
          !!sourceVersion &&
          (!original ||
            original.key !== sourceVersionKey(sourceVersion) ||
            (!original.value && !original.error))
        }
        sourceError={
          sourceVersion && original?.key === sourceVersionKey(sourceVersion)
            ? original.error
            : ''
        }
        onSourceRequest={(version) => setSourceVersion(version)}
        onRetrySource={retrySource}
        viewState={props.inspecting && sources.length && initial.doc.structuredView
          ? {...initial.doc.structuredView,mode:'original'}:initial.doc.structuredView}
        onViewChange={props.onViewChange}
        locked={props.locked}
        initialDirty={!!props.doc.structured!.working}
        initialMode={props.inspecting && sources.length || showingOriginal(props.doc) ? 'original' : props.doc.recognition ? 'proofread' : 'read'}
        bodyStyle={props.bodyStyle}
        t={props.t}
        onChange={props.onChange}
        onSave={props.onSave}
        recognition={props.doc.recognition}
        onRecognizeRegion={props.onRecognizeRegion}
        versionDocument={props.doc}
        onManageSource={props.onManageSource}
        onImportComplex={props.onImportComplex}
        onRestoreVersion={props.onRestoreVersion}
      />
    </>
  );
}
