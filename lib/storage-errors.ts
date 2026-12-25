export function resourceProtectionMessage(error: unknown): string | null {
  const code = error instanceof Error ? error.message : '';
  if (code === 'library-original-budget')
    return '单份原件最多 32 MiB。本次操作未写入，现有资料仍保留。';
  if (code === 'library-resource-budget' || code === 'draft-archive-budget')
    return '资料库原件与图片资源最多保留 64 MiB，含恢复资源。本次操作未写入，现有资料和草稿仍保留。';
  if (code === 'library-structured-metadata-budget')
    return '结构稿及识别诊断超过 8 MiB。本次操作未写入，当前内容仍保留。';
  if (code === 'library-backup-budget')
    return '完整备份超过 100 MiB。本次操作已停止，原件和校订稿不会被拆散或遗漏。';
  if (
    [
      'missing-draft-resource',
      'draft-resource-hash-mismatch',
      'immutable-library-resource-conflict',
      'draft-original-mismatch',
    ].includes(code)
  )
    return '原件或图片资源缺失或与记录不一致。本次操作未写入，现有资料和草稿仍保留。';
  return null;
}
export function storageFailureMessage(error: unknown, closing = false): string {
  const resource = resourceProtectionMessage(error);
  if (resource) return resource;
  if (
    error instanceof Error &&
    error.message === 'library-changed-in-another-window'
  )
    return '资料库已被其他 Malo 窗口更新。当前内容尚未写入，请先创建备份，再关闭其他窗口并重新载入。';
  if (error instanceof Error && error.name === 'QuotaExceededError')
    return '存储空间不足，当前内容尚未写入。请先创建备份，再释放磁盘空间。';
  return closing
    ? '草稿保存失败，请勿关闭窗口。'
    : '文档库保存失败，当前内容仍在窗口中。请勿关闭窗口，请检查存储空间及其他 Malo 窗口。';
}
export function resourceCleanupMessage(error: unknown, phase: 'preview' | 'cleanup' = 'preview'): string {
  const code = error instanceof Error ? error.message : '';
  if (code === 'resource-cleanup-plan-stale')
    return '资料库或资源使用情况已改变，尚未删除资源。请重新检查并确认清单。';
  if (code === 'resource-cleanup-another-window')
    return '其他 Malo 窗口仍在使用此资料库，已停止清理并保留全部资源。关闭其他窗口后重新检查。';
  if (code === 'resource-cleanup-coordination-unavailable')
    return '当前环境无法安全协调资源使用，已停止清理并保留全部资源。';
  if (code === 'resource-cleanup-unsafe-backup')
    return '有备份无法完整核对，已停止清理并保留全部资源。请先检查备份或创建完整备份。';
  if (
    ['resource-cleanup-unsafe-state', 'invalid-document-order'].includes(code)
  )
    return '资料库记录无法完整核对，已停止清理并保留全部资源。';
  // Preparing the list saves the current library. Applying it is a separate
  // transaction, so an aborted cleanup says nothing about unsaved edits.
  if (phase === 'cleanup')
    return resourceProtectionMessage(error) ?? '资源清理未完成。请点“重新检查”，核对清单后重试。';
  return storageFailureMessage(error);
}
