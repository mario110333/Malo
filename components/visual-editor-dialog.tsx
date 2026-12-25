import { Image } from 'lucide-react';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { InsertImagePreview } from './insert-image-preview';
import { safeAddress } from '@/lib/visual-editor-address';
import { LocalLinkPicker } from './local-links';
import type { VisualInsertDialogState } from './visual-editor-types';
type Props = {
  documentId: string;
  dialog: VisualInsertDialogState;
  error: string;
  imageBusy: boolean;
  t: (key: string) => string;
  assetRoot?: string;
  canInsertLocalImage: boolean;
  setDialog: (dialog: VisualInsertDialogState) => void;
  closeDialog: () => void;
  applyDialog: (removeLink?: boolean) => void;
  localImage: () => Promise<void>;
};
/** Form presentation has no editor lease, selection bookmark or async image ownership. */
export function VisualEditorDialog({
  dialog,
  error,
  imageBusy,
  setDialog,
  closeDialog,
  applyDialog,
  localImage,
  ...props
}: Props) {
  const sourceLabel = dialog.inlineFormula ? 'LaTeX' : dialog.kind === 'special' ? '此内容的 Markdown' : '代码内容';
  return (
    <DialogFrame
      className="editor-insert-dialog"
      title={props.t(
        dialog.kind === 'special'
          ? (dialog.inlineFormula ? '编辑公式' : '修改此内容')
          : dialog.kind === 'link'
            ? (dialog.existing ? '编辑链接' : '插入链接')
            : dialog.kind === 'code'
              ? (dialog.existing ? '编辑代码块' : '插入代码块')
              : (dialog.existing ? '编辑图片' : '插入图片'),
      )}
      closeLabel={props.t('关闭')}
      onClose={closeDialog}
      busy={imageBusy}
      initialFocus="[data-visual-insert-input]"
      actions={
        <>
          {dialog.kind === 'link' && dialog.existing && (
            <Button
              variant="ghost"
              className="editor-remove-link"
              onClick={() => applyDialog(true)}
            >
              {props.t('移除链接')}
            </Button>
          )}
          <span className="dialog-action-spacer" />
          <Button variant="outline" disabled={imageBusy} onClick={closeDialog}>
            {props.t('取消')}
          </Button>
          <Button disabled={imageBusy} onClick={() => applyDialog()}>
            {props.t('应用修改')}
          </Button>
        </>
      }
    >
      {error && (
        <p className="editor-insert-error" role="alert">
          {error}
        </p>
      )}
      {dialog.kind === 'link' && <LocalLinkPicker documentId={props.documentId} value={dialog.value} onPicked={value => setDialog({ ...dialog, value })} disabled={imageBusy} t={props.t} />}
      {dialog.kind === 'special' || dialog.kind === 'code' ? (
        <>
          {dialog.kind === 'code' && (
            <label>
              {props.t('代码语言')}
              <input
                aria-label={props.t('代码语言')}
                value={dialog.language}
                onChange={(event) =>
                  setDialog({ ...dialog, language: event.target.value })
                }
              />
            </label>
          )}
          <label>
            {props.t(sourceLabel)}
            <textarea
              data-visual-insert-input
              aria-label={props.t(sourceLabel)}
              value={dialog.value}
              onChange={(event) =>
                setDialog({ ...dialog, value: event.target.value })
              }
            />
          </label>
        </>
      ) : (
        <>
          <label>
            {props.t(dialog.kind === 'image' ? '替代文字' : '显示文字')}
            <input
              aria-label={props.t(
                dialog.kind === 'image' ? '替代文字' : '显示文字',
              )}
              value={dialog.text ?? ''}
              onChange={(event) =>
                setDialog({ ...dialog, text: event.target.value })
              }
            />
          </label>
          <label>
            {props.t('地址')}
            <input
              data-visual-insert-input
              aria-label={props.t('地址')}
              value={dialog.value}
              onChange={(event) =>
                setDialog({ ...dialog, value: event.target.value })
              }
            />
          </label>
          {dialog.kind === 'image' && props.canInsertLocalImage && (
            <Button
              variant="outline"
              disabled={imageBusy}
              onClick={() => void localImage()}
            >
              <Image aria-hidden="true" />
              {props.t(imageBusy ? '正在读取本地文档…' : '选择本地图片')}
            </Button>
          )}
          {dialog.value &&
            safeAddress(dialog.value) &&
            (dialog.kind === 'image' ? (
              <InsertImagePreview address={dialog.value} alt={dialog.text ?? ''} assetRoot={props.assetRoot} t={props.t}/>
            ) : (
              <p className="link-preview">
                {dialog.text || dialog.value}
                <small>{dialog.value}</small>
              </p>
            ))}
        </>
      )}
    </DialogFrame>
  );
}
