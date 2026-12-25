type StartupHost = { host: true; theme: string; locale: string; pending: boolean; progress?: number };
type StartupShell = { stage: (stage: 'library' | 'document', label?: string) => void; complete: () => void; release: () => void };
type StartupWindow = Window & { __maloNativeStartup?: StartupHost; __maloStartup?: StartupShell };

export function setStartupStage(stage: 'library' | 'document', label?: string): void {
  (window as StartupWindow).__maloStartup?.stage(stage, label);
}

export function completeStartup(): void {
  (window as StartupWindow).__maloStartup?.complete();
}

// The application's existing error UI owns its retry and data protection.
export function failStartup(): void {
  (window as StartupWindow).__maloStartup?.release();
}

export function isNativeStartupPending(): boolean {
  const host = (window as StartupWindow).__maloNativeStartup;
  return host?.host === true && host.pending;
}

// Only the opaque native entrance permits waiting for the first resize
// notification instead of forcing a synchronous layout during React commit.
export function isNativeEntranceCovered(): boolean {
  return document.getElementById('startup-shell')?.hasAttribute('data-native-cover') === true;
}
