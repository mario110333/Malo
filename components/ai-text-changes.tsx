import { useMemo, useState } from 'react';
import { boundedTextDifferences } from '@/lib/bounded-text-diff';

export function AiTextChanges({
  before,
  after,
  t,
}: {
  before: string;
  after: string;
  t: (text: string) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  const difference = useMemo(
    () => (expanded ? boundedTextDifferences(before, after) : null),
    [before, after, expanded],
  );
  function line(added: boolean) {
    const text = added ? after : before;
    const parts = [];
    let last = 0;
    for (const change of difference?.changes ?? []) {
      const from = added ? change.afterStart : change.beforeStart,
        to = added ? change.afterEnd : change.beforeEnd;
      parts.push(text.slice(last, from));
      if (to > from)
        parts.push(
          added ? (
            <ins key={from}>{text.slice(from, to)}</ins>
          ) : (
            <del key={from}>{text.slice(from, to)}</del>
          ),
        );
      last = to;
    }
    return [...parts, text.slice(last)];
  }
  return (
    <details
      className="ai-change-review"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>{t('查看文字变化')}</summary>
      {difference &&
        (difference.changes.length ? (
          <>
            {difference.limited && <p>{t('长段落按段对照')}</p>}
            <section>
              <h4>{t('原文')}</h4>
              <div>{line(false)}</div>
            </section>
            <section>
              <h4>{t('建议稿')}</h4>
              <div>{line(true)}</div>
            </section>
          </>
        ) : (
          <p>{t('文字相同')}</p>
        ))}
    </details>
  );
}
