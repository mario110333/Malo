import { useEffect, useState } from 'react';
import './ai-request-status.css';

type Progress = { startedAt: number; modelName?: string; receiving?: boolean };

export function useAiRequestProgress() {
  const [progress, setProgress] = useState<Progress | null>(null);
  const startProgress = (modelName?: string) => {
    const attempt = { startedAt: Date.now(), modelName };
    setProgress(attempt);
    return () => setProgress(current => current === attempt ? { ...attempt, receiving: true } : current);
  };
  return { progress, startProgress };
}

function RequestElapsed({ startedAt, label }: { startedAt: number; label: string }) {
  const secondsSinceStart = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const [seconds, setSeconds] = useState(secondsSinceStart);
  useEffect(() => {
    let interval: number;
    const update = () => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    const sync = () => {
      window.clearInterval(interval);
      update();
      if (!document.hidden) interval = window.setInterval(update, 1000);
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', sync); };
  }, [startedAt]);
  const minutes = Math.floor(seconds / 60);
  return <span className="ai-request-elapsed" role="timer" aria-label={label} aria-live="off" title={label}>
    <time dateTime={`PT${seconds}S`}>{minutes}:{String(seconds % 60).padStart(2, '0')}</time>
  </span>;
}

export function AiRequestStatus({ startedAt, modelName, receiving = false, task, t }: Progress & {
  task: string;
  t: (key: string) => string;
}) {
  return <div className="ai-request-status">
    <span className="ai-request-indicator" aria-hidden="true" />
    <output className="ai-request-description" aria-atomic="true">
      <strong>{t(receiving ? '正在接收回复' : '等待服务回复')}</strong>
      <span>{task}{modelName ? ' · ' + modelName : ''}</span>
    </output>
    <RequestElapsed startedAt={startedAt} label={t('已用时间')} />
  </div>;
}
