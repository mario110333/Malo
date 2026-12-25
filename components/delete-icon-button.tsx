import { Trash2 } from 'lucide-react';

export function DeleteIconButton({ label, onClick, className = '' }: { label: string; onClick: () => void; className?: string }) {
  return <button type="button" className={`delete-icon-button ${className}`} title={label} aria-label={label} onClick={onClick}><Trash2 aria-hidden="true" /></button>;
}
