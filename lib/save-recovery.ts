import type { SaveWait } from './native-files';
import type { ReaderDocument } from './documents';

export type SaveRecoveryAction = 'check-file' | 'relink' | 'occupied-document' | 'resource-location' | 'recover-copy' | 'backup-library' | 'query-save';
export type SaveRecoveryRequest = { documentId: string; action: SaveRecoveryAction; path?: string };
export type SaveIntent = 'create' | 'as' | 'write';
export type SaveFailureDetails = {
  intent?: SaveIntent;
  errorCode?: string;
  errorStage?: string;
  errorCause?: string;
  recoveryPath?: string;
  errorTargetPath?: string;
  outputOutcome?: string;
  hasSaveReceipt?: boolean;
};
export type FileSaveState = SaveFailureDetails & {
  activity?: 'write' | 'query';
  savedAt?: number;
  notice?: 'cancel' | 'download';
  noticeAt?: number;
  error?: string;
  wait?: SaveWait;
};

/** A forced picker must keep the same protections as an explicit Save As. */
export function saveIntentFor(target: Pick<ReaderDocument, 'filePath' | 'origin' | 'fileVersion'>, saveAs: boolean): SaveIntent {
  if (!target.filePath) return 'create';
  return saveAs || target.origin === '内置' || !target.fileVersion ? 'as' : 'write';
}
export const SAVE_WAIT_TEXT: Record<SaveWait['stage'], string> = {
  choosing: '正在等待选择保存位置，取消后会保留草稿。',
  checking: '正在核对目标文件，取消后会保留草稿。',
  cancelling: '正在取消选择…',
  waiting: '正在等待保存结果，请勿重复保存。',
};
const blockedBeforeWrite = (details?: SaveFailureDetails) => details?.errorCode === 'source-unconfirmed' && details.errorStage === 'prepare' && !details.hasSaveReceipt && !details.outputOutcome;

export function resourceRootMatches(source?: string, root?: string) {
  if (!source || !root) return false;
  const key = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  const directory = source.replace(/[/\\][^/\\]+$/, '');
  return directory !== source && key(directory) === key(root);
}

// Capture the reason alongside the permission sent to the native picker. The
// editor may no longer have the same retainers when the picker returns.
export function resourceRootRestriction(options: {
  plainText: boolean; firstFile: boolean; retainsEditor: boolean; hasLocalImages: boolean; hasAssetSource: boolean;
}) {
  if (options.plainText || options.firstFile) return undefined;
  if (options.hasLocalImages && !options.hasAssetSource) return 'association';
  if (options.retainsEditor) return 'history';
  return undefined;
}

export function resourceSaveError(code: string, restriction?: ReturnType<typeof resourceRootRestriction>) {
  switch (code) {
    case 'association-resources-unverified':
      if (restriction === 'association') return '当前稿件仍关联原文件的本地图片。请在原文件夹内另存，或先保留草稿。';
      if (restriction === 'history') return '编辑或撤销记录仍需使用原图片目录。请在原文件夹内另存，或先保留草稿。';
      return '图片目录和原文件关联不一致。稿件已保留，请先检查资源位置。';
    case 'asset-source-unavailable': return '无法确认本地图片来源。请先检查资源位置，或重新插入图片后另存。';
    case 'asset-source-changed': return '原文件或图片已变化。请检查文件变更和资源位置，当前稿件仍保留。';
    case 'asset-target-exists': return '目标文稿已存在。请另选新文件名，原稿与现有文件均已保留。';
    case 'asset-missing': return '找不到引用的本地图片。请先恢复图片，或重新插入图片后另存。';
    case 'asset-conflict': return '目标文件夹有同名但内容不同的图片。请另选空文件夹，原图未被覆盖。';
    case 'asset-path': return '图片路径无法安全复制。请把图片放在文稿目录内，或重新插入图片后另存。';
    case 'asset-rollback-failed': return '文稿未写入，部分新建图片未能回收。请检查目标文件夹，原稿仍保留。';
    case 'image-too-large':
    case 'asset-format': return '本地图片过大或格式无法复制。请检查图片后另存，原稿仍保留。';
    default: return code.startsWith('asset-')
      ? '本地图片复制未完成，文档未写入。请检查缺失图片、目标同名资源，或改用空目录；上级目录图片请先通过插入图片导入。'
      : undefined;
  }
}

export function saveFailureMessage(code: string, outcome?: string, restriction?: ReturnType<typeof resourceRootRestriction>) {
  if (code === 'save-history-prepare-failed')
    return '保存前版本保护未完成，尚未写入文件。当前稿仍保留，请处理存储空间或重试。';
  if (code === 'save-history-unconfirmed')
    return '文件已写入，旧版本历史尚未确认。当前稿和保存前版本均已保留，请查询本次保存结果继续完成。';
  // Lost evidence takes precedence over advice for a definite rejection.
  if (code === 'source-unconfirmed' || code === 'invalid-result' || outcome === 'unknown')
    return '文件写入或关联结果尚未确认，当前稿件仍在窗口中。请先导出完整恢复备份；终态确认前暂停再次写入和关闭。';
  switch (code) {
    case 'association-unconfirmed': return '外部文件已写入，资料库关联交接未完成。稿件与保护引用仍保留，请用“检查文件变更”重试。';
    case 'save-picker-failed': return 'Windows 未能返回保存位置。文件未写入，请重新另存。';
    case 'save-folder-unavailable': return '目标文件夹已断开或无法访问。文件未写入，请重新选择保存位置。';
    case 'encoding-error':
    case 'encoding-required': return '当前编码无法完整保留正文，文件未写入。请检查特殊字符和文首的隐藏字符，草稿仍保留。';
    case 'target-open': return '目标文件已由另一篇文档打开，请选择其他位置。';
    case 'conflict-recovery': return '文件发生并发修改，目标可能已写入。外部版本保存在下列副本中，请到设置中恢复保存副本。';
    case 'not-opened': return '请重新导入原文件以恢复写入权限，草稿会保留；也可以另存为新文件。';
    case 'conflict': return '原文件已变更或被删除，未覆盖它。草稿仍保留，请另存为新文件。';
    default: return resourceSaveError(code, restriction) ?? '保存失败，草稿仍保留。可另存为新文件。';
  }
}

export function saveRecovery(details?: SaveFailureDetails): { action: SaveRecoveryAction; path?: string } | null {
  if (!details?.errorCode) return null;
  if (blockedBeforeWrite(details)) return null;
  const code = details.errorCode;
  // An ordinary file receipt cannot prove an independently unknown adoption.
  if (code === 'association-unconfirmed' && details.errorStage === 'settle') return { action: 'backup-library' };
  if (details.hasSaveReceipt) return { action: 'query-save' };
  if (details.outputOutcome === 'unknown' || code === 'source-unconfirmed' ||
    code === 'association-unconfirmed' && details.errorStage === 'receipt') return { action: 'backup-library' };
  if (details.outputOutcome === 'committed-unverified' ||
    ['association-unconfirmed', 'source-unconfirmed', 'conflict', 'source-epoch'].includes(code)) return { action: 'check-file' };
  if (code === 'conflict-recovery') return { action: 'recover-copy', path: details.recoveryPath };
  if (['not-opened', 'not-found'].includes(code)) return { action: 'relink' };
  if (code === 'target-open' && details.errorTargetPath) return { action: 'occupied-document', path: details.errorTargetPath };
  if (resourceSaveError(code)) return { action: 'resource-location' };
  return null;
}

/** Retrying is positive permission. Failure or a missing receipt is not proof. */
export function saveRetryAllowed(details?: SaveFailureDetails) {
  if (!details || details.intent === 'as' || saveNeedsVerification(details) || saveRecovery(details)) return false;
  return details.outputOutcome === 'not-committed' ||
    (details.errorStage === 'prepare' && !details.outputOutcome);
}

export const SAVE_RECOVERY_LABELS: Record<SaveRecoveryAction, string> = {
  'check-file': '检查文件变更',
  relink: '重新关联文件',
  'occupied-document': '查看占用资料',
  'resource-location': '检查资源位置',
  'recover-copy': '恢复保存副本',
  'backup-library': '导出完整恢复备份',
  'query-save': '查询本次保存结果',
};

export function saveNeedsVerification(details?: SaveFailureDetails): boolean {
  if (blockedBeforeWrite(details)) return false;
  return !!details?.hasSaveReceipt || details?.outputOutcome === 'unknown' || details?.outputOutcome === 'committed-unverified' ||
    details?.outputOutcome === 'committed-with-recovery' ||
    ['association-unconfirmed', 'source-unconfirmed', 'conflict-recovery'].includes(details?.errorCode ?? '');
}
