import { useEffect, useRef, useState } from 'react';
import { ExternalLink, RotateCcw, Wrench } from 'lucide-react';
import { Button } from './ui/button';
import type { FileBridge } from '@/lib/native-files';
import {
  requestIntegration,
  type IntegrationOperation,
  type IntegrationStatus,
} from '@/lib/windows-integration';

const errors: Record<string, string> = {
  conflict:
    '检测到其他安装副本的登记冲突，不能修复。请先确认要保留的安装副本。',
  portable: '当前为便携副本，不能修复应用登记。请使用正式安装版。',
  'resources-missing': '登记所需资源不完整，不能修复。请重新安装完整版本。',
  'access-denied': '无法访问应用登记，请检查权限后重试。',
  'rollback-incomplete':
    '应用登记修复失败，回滚未完整完成。请重新检查关联并使用完整安装版修复。',
  busy: '关联操作正在进行，请稍后重新检查。',
  timeout: '关联操作超时，结果尚未确认。请重新检查。',
  'administrator-required':
    '修复系统级登记需要管理员权限，请接受 Windows 权限提示。',
  'elevation-cancelled': '已取消管理员授权，系统级登记未修复。请重新检查。',
  'elevation-timeout':
    '管理员修复尚未确认完成。请处理 Windows 权限提示后重新检查。',
};
const states: Record<IntegrationStatus['fileTypes'][number]['state'], string> =
  {
    dedicated: 'Malo 专用关联',
    generic: '通用 Malo 关联',
    other: '其他应用',
    unknown: '未知（未确认当前默认应用）',
  };

export function WindowsIntegration({
  bridge,
  active,
  t,
}: {
  bridge?: FileBridge;
  active: boolean;
  t: (text: string) => string;
}) {
  const pending = useRef<AbortController | null>(null);
  const [operation, setOperation] = useState<IntegrationOperation | null>(null);
  const [result, setResult] = useState<IntegrationStatus | null>(null);
  const [error, setError] = useState('');
  const [openedSettings, setOpenedSettings] = useState(false);
  useEffect(() => {
    if (!active) pending.current?.abort();
    return () => pending.current?.abort();
  }, [active]);
  const run = async (next: IntegrationOperation) => {
    if (!bridge || !active || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setOperation(next);
    setError('');
    setOpenedSettings(false);
    // Retain the last check while busy, but never leave a stale repair action after failure.
    try {
      const status = await requestIntegration(bridge, next, controller.signal);
      if (!controller.signal.aborted) {
        setResult(status);
        setOpenedSettings(next === 'settings');
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setResult(null);
        setError(
          errors[failure instanceof Error ? failure.message : ''] ??
            '关联操作失败，结果尚未确认。请重新检查后重试。',
        );
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setOperation(null);
      }
    }
  };
  const repairAllowed =
    !!result && result.needsRepair && result.canRepair && !result.conflict;
  const repairReason = !result
    ? '请先检查关联，再判断是否需要修复。'
    : result.conflict
      ? errors.conflict
      : !result.canRepair
        ? result.issues.includes('portable')
          ? errors.portable
          : result.issues.includes('resources-missing')
            ? errors['resources-missing']
            : '当前副本不能修复登记，请使用完整的正式安装版。'
        : !result.needsRepair
          ? '应用登记完整，无需修复。'
          : result.requiresElevation
            ? '修复系统级登记需要管理员确认，Windows 将显示权限提示。'
            : '';
  return (
    <section
      className="settings-section windows-integration"
      aria-label={t('Windows 文件关联')}
      aria-busy={!!operation}
    >
      <h4>{t('Windows 文件关联')}</h4>
      <p className="setting-help">
        {t(
          '检查 MD、Markdown 与 TXT 的应用登记和当前默认关联。修复仅补齐应用登记，默认选择须在 Windows 设置中确认。',
        )}
      </p>
      <div className="update-actions">
        <Button
          variant="outline"
          disabled={!bridge || !!operation}
          onClick={() => void run('check')}
        >
          <RotateCcw />
          {t(operation === 'check' ? '正在检查…' : '检查关联')}
        </Button>
        <Button
          variant="outline"
          disabled={!bridge || !!operation || !repairAllowed}
          aria-describedby="windows-integration-repair-help"
          onClick={() => void run('repair')}
        >
          <Wrench />
          {t(operation === 'repair' ? '正在修复…' : '修复应用登记')}
        </Button>
        <Button
          variant="outline"
          disabled={!bridge || !!operation}
          onClick={() => void run('settings')}
        >
          <ExternalLink />
          {t('打开默认应用设置')}
        </Button>
      </div>
      <p className="setting-help" id="windows-integration-repair-help">
        {t(
          !bridge
            ? '关联操作仅在 Windows 桌面版中可用。'
            : operation
              ? '请等待当前关联操作完成。'
              : repairReason,
        )}
      </p>
      <output className="update-result" aria-live="polite" aria-atomic="true">
        {operation ? (
          t(
            operation === 'repair'
              ? '正在修复应用登记…'
              : operation === 'settings'
                ? '正在打开 Windows 默认应用设置…'
                : '正在检查应用登记及当前默认关联…',
          )
        ) : error ? (
          t(error)
        ) : result ? (
          <>
            {openedSettings && (
              <strong>
                {t(
                  '已打开 Windows 默认应用设置。请在那里确认默认选择，再返回检查关联。',
                )}
              </strong>
            )}
            <strong>
              {t(
                result.conflict
                  ? errors.conflict
                  : result.repairStatus === 'repaired'
                    ? '应用登记已修复；当前默认应用未被更改。'
                    : result.registered && !result.needsRepair
                      ? '应用登记完整。'
                      : '应用登记不完整或尚未确认。',
              )}
            </strong>
            <span>
              {t(
                result.machineRegistered
                  ? '系统级应用登记完整。'
                  : '系统级应用登记尚未完整。',
              )}
            </span>
            {result.fileTypes.map((file) => (
              <span key={file.extension}>
                {file.extension}{t('：')}{t(states[file.state])}
              </span>
            ))}
            {result.issues.length > 0 && (
              <span>
                {t(
                  '登记检查发现问题；可修复时使用“修复应用登记”，再重新检查。',
                )}
              </span>
            )}
            <span>
              {t(
                '修复登记不会替你选择默认应用，也不保证 Windows 默认应用列表或文件图标已刷新。',
              )}
            </span>
          </>
        ) : (
          t('尚未检查关联。')
        )}
      </output>
    </section>
  );
}
