import { useLayoutEffect, useRef } from 'react';
import { pointerAction, showEditor } from '@/lib/reading-motion';
import { flushSync } from 'react-dom';
import {
  activeEditorKind,
  cancelEditorSwitch,
  runEditorCommand,
  settleBodyInput,
  settleEditorInput,
  type EditorKind,
  type EditorSnapshot,
  type EditorSwitchTicket,
} from '@/lib/editor-session';
import {
  loadMarkdownEditor,
  loadVisualEditor,
  prepareEditorSwitch,
  waitForEditorSwitch,
  type EditorSwitchResult,
} from '@/components/prepared-editors';
import { usePendingTask, waitForEditorActivation } from './use-pending-task';
import type { TextAnchor } from '@/lib/annotations';
import type { BodyActivationRequest } from './use-body-activation';

import type { SpaceEditorPlace } from '@/lib/space-editor-place';

type Entry = { anchor?: TextAnchor; activation?: BodyActivationRequest; resume?: SpaceEditorPlace };
type PreparedSwitch = Extract<EditorSwitchResult, { ok: true }>;
type Operation = { token: number; ticket?: EditorSwitchTicket };
type Options = {
  scope: string;
  documentId?: string;
  documentIds: readonly string[];
  value: string;
  mode: 'read' | EditorKind;
  unavailable?: boolean;
  locked?: boolean;
  t: (key: string) => string;
  onError: (message: string) => void;
  onValue: (documentId: string, value: string) => void;
  beforeEnter?: (to: EditorKind, entry?: Entry) => void;
  acquire?: (receiving?: Promise<void>) => Promise<boolean>;
  peerEditing?: boolean;
  onEnter: (to: EditorKind) => void;
  beforeSwitch?: (from: EditorKind) => void;
  onSwitch: (to: EditorKind, result: PreparedSwitch) => void;
  onRollback: (from: 'read' | EditorKind) => void;
  onExit: (from: EditorKind, snapshot: EditorSnapshot) => void;
};

/** Owns only editor transitions. Pane geometry, layout and document state stay with adapters. */
export function useEditorModeController(options: Options) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const task = usePendingTask(options.scope);
  const owner = useRef<Operation | null>(null);
  useLayoutEffect(() => {
    const operations = owner;
    return () => {
      if (operations.current?.ticket)
        cancelEditorSwitch(operations.current.ticket);
      operations.current = null;
    };
  }, [options.scope]);
  const valid = (operation: Operation) =>
    owner.current === operation && task.isCurrent(operation.token);
  const start = (label: string) => {
    if (owner.current || !task.isScopeCurrent()) return null;
    const operation: Operation = { token: task.begin(options.t(label)) };
    if (operation.token < 0) return null;
    owner.current = operation;
    return operation;
  };
  const finish = (operation: Operation) => {
    if (owner.current === operation) owner.current = null;
    task.finish(operation.token);
  };
  const report = (operation: Operation, error: unknown, fallback: string) => {
    if (valid(operation))
      options.onError(
        options.t(error instanceof Error ? error.message : fallback),
      );
  };
  const invalidate = () => {
    if (owner.current?.ticket) cancelEditorSwitch(owner.current.ticket);
    owner.current = null;
    // Abort this scope's activation wait and end only the superseded feedback.
    const token = task.begin('');
    task.finish(token);
  };

  async function switchView(to: EditorKind): Promise<boolean> {
    const current = latest.current;
    const from = activeEditorKind(current.documentId ?? '') ?? current.mode;
    if (!current.documentId || current.unavailable) return false;
    if (from === to) return true;
    if (from === 'read') return enter(to);
    const animate = pointerAction();
    const operation = start('正在切换编辑视图…');
    if (!operation) return false;
    try {
      current.beforeSwitch?.(from);
      const result = await prepareEditorSwitch({
        documentId: current.documentId,
        documentIds: current.documentIds,
        from,
        to,
        value: current.value,
      });
      if (!result.ok) {
        report(operation, new Error(result.error), result.error);
        return false;
      }
      operation.ticket = result.ticket;
      if (!valid(operation) || latest.current.mode !== from) {
        cancelEditorSwitch(result.ticket);
        return false;
      }
      if (result.value !== current.value)
        current.onValue(current.documentId, result.value);
      current.onSwitch(to, result);
      const mounted = await waitForEditorSwitch(result.ticket);
      if (!valid(operation)) {
        cancelEditorSwitch(result.ticket);
        return false;
      }
      if (!mounted) {
        cancelEditorSwitch(result.ticket);
        current.onRollback(from);
        report(
          operation,
          null,
          '编辑器加载失败，已返回原编辑视图。草稿仍保留。',
        );
      }
      if (mounted && animate()) showEditor(current.documentId,to);
      return mounted;
    } catch (error) {
      if (operation.ticket) {
        cancelEditorSwitch(operation.ticket);
        if (valid(operation)) current.onRollback(from);
      }
      report(operation, error, '编辑器交接失败，请重试。');
      return false;
    } finally {
      finish(operation);
    }
  }

  async function enter(to: EditorKind, entry?: Entry): Promise<boolean> {
    const current = latest.current;
    if (
      !current.documentId ||
      current.unavailable ||
      (to === 'visual' && current.locked)
    )
      return false;
    // Body activation calls visual entry itself; waiting on that same input here would deadlock.
    if (to === 'source') {
      try {
        await settleBodyInput();
      } catch (error) {
        if (task.isScopeCurrent())
          current.onError(
            current.t(
              error instanceof Error
                ? error.message
                : '编辑器交接失败，请重试。',
            ),
          );
        return false;
      }
      if (!task.isScopeCurrent()) return false;
    }
    // A peer can own a live session for this same file. Acquire it before
    // activating the receiving view, even when both views request visual mode.
    const mode = current.peerEditing ? 'read' : activeEditorKind(current.documentId) ?? latest.current.mode;
    if (mode === to) return true;
    if (mode !== 'read') return switchView(to);
    const animate = pointerAction();
    const operation = start(
      to === 'source' ? '正在准备源码编辑…' : '正在准备正文编辑…',
    );
    if (!operation) return false;
    try {
      await (to === 'source' ? loadMarkdownEditor() : loadVisualEditor());
      if (!valid(operation)) return false;
      if (!entry?.activation) current.beforeEnter?.(to, entry);
      if (current.acquire && !(await current.acquire(entry?.activation?.receiving))) return false;
      if (!valid(operation)) return false;
      if (entry?.activation) {
        if (entry.activation.settleInput && !await entry.activation.settleInput()) return false;
        if (!valid(operation)) return false;
        // The ready buffer and receiving view must exchange ownership in this
        // turn. A deferred React commit could otherwise accept a newer IME
        // group on the buffer before mounting and then blur it into plain text.
        flushSync(() => { current.beforeEnter?.(to, entry); current.onEnter(to); });
      } else current.onEnter(to);
      const mounted = await waitForEditorActivation(
        current.documentId,
        to,
        task.signal(operation.token),
      );
      if (!valid(operation)) return false;
      if (!mounted) {
        current.onRollback('read');
        report(operation, null, '编辑器加载失败，请重试。');
      }
      if (mounted && to === 'source' && animate()) showEditor(current.documentId,to);
      return mounted;
    } catch (error) {
      report(operation, error, '编辑器加载失败，请重试。');
      return false;
    } finally {
      finish(operation);
    }
  }

  async function exit(receiving?: Promise<void>): Promise<boolean> {
    const current = latest.current;
    // A pane hands off its own input. The receiving pane's activation waits
    // for this exit, so awaiting all body inputs here would wait on itself.
    try {
      await settleBodyInput(current.documentId, receiving);
    } catch (error) {
      if (task.isScopeCurrent())
        current.onError(
          current.t(
            error instanceof Error ? error.message : '编辑器交接失败，请重试。',
          ),
        );
      return false;
    }
    if (!task.isScopeCurrent()) return false;
    invalidate();
    if (!current.documentId) return true;
    const from = activeEditorKind(current.documentId) ?? latest.current.mode;
    if (from === 'read') return true;
    const operation = start('正在切换阅读视图…');
    if (!operation) return false;
    try {
      const snapshot = await settleEditorInput(from, current.documentId);
      if (!valid(operation) || latest.current.mode !== from) return false;
      snapshot.save();
      if (snapshot.value !== latest.current.value)
        current.onValue(current.documentId, snapshot.value);
      current.onExit(from, snapshot);
      return true;
    } catch (error) {
      report(operation, error, '编辑器交接失败，请重试。');
      return false;
    } finally {
      finish(operation);
    }
  }

  async function format(name: string, readingAnchor?: TextAnchor): Promise<boolean> {
    const current = latest.current;
    if (!current.documentId || current.locked) return false;
    try {
      await settleBodyInput();
      if (
        !task.isScopeCurrent() ||
        !(await enter('visual')) ||
        !task.isScopeCurrent()
      )
        return false;
      const snapshot = await settleEditorInput('visual', current.documentId);
      if (
        !task.isScopeCurrent() ||
        activeEditorKind(current.documentId) !== 'visual'
      )
        return false;
      if (readingAnchor && snapshot.value !== current.value) return false;
      snapshot.save();
      return runEditorCommand(current.documentId, name, readingAnchor);
    } catch (error) {
      if (task.isScopeCurrent())
        current.onError(
          current.t(
            error instanceof Error ? error.message : '编辑器交接失败，请重试。',
          ),
        );
      return false;
    }
  }
  return {
    enter,
    switchView,
    exit,
    format,
    invalidate,
    task,
    pending: !!task.pending,
  };
}
