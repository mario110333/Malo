import { isCompositionKey } from '@/lib/keyboard-composition';
import { Check } from 'lucide-react';
import type { MatchOptions } from '@/lib/compact-search';
import { FloatingPanel } from './floating-panel';
import type { WorkspaceProps } from './workspace-find-types';

export function WorkspaceFindOptions({
  anchor,
  attached,
  rules,
  change,
  source,
  open,
  onClose,
  t,
}: {
  anchor: string;
  attached?: React.RefObject<HTMLElement | null>;
  rules: MatchOptions;
  change: (value: MatchOptions) => void;
  source: boolean;
  open: boolean;
  onClose: () => void;
  t: WorkspaceProps['t'];
}) {
  return (
    <FloatingPanel
      dismissOnInteractOutside
      id="workspace-find-options-menu"
      open={open}
      onClose={onClose}
      title={t('搜索选项')}
      hideHeader
      closeLabel={t('关闭')}
      anchorId={anchor}
      scopeRef={attached}
      placement={attached ? 'attached' : undefined}
      width={220}
      modalBelow={0}
      className="find-menu find-options-menu"
    >
      <div
        role="menu"
        tabIndex={-1}
        aria-label={t('搜索选项')}
        onKeyDown={(event) => {
          if (isCompositionKey(event.nativeEvent)) return;
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('button'),
            );
            const at = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            buttons[
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? buttons.length - 1
                  : (at +
                      (event.key === 'ArrowDown' ? 1 : -1) +
                      buttons.length) %
                    buttons.length
            ]?.focus();
          }
        }}
      >
        {(
          [
            ['caseSensitive', '区分大小写'],
            ['wholeWord', '全词匹配'],
            ...(source ? [['regexp', '正则表达式']] : []),
          ] as [keyof MatchOptions, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            role="menuitemcheckbox"
            aria-checked={rules[key]}
            onClick={() => change({ ...rules, [key]: !rules[key] })}
          >
            <span>{t(label)}</span>
            <span className="find-option-tick">{rules[key] && <Check />}</span>
          </button>
        ))}
      </div>
    </FloatingPanel>
  );
}
