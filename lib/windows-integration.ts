import type { FileBridge } from './native-files';

export type IntegrationOperation = 'check' | 'repair' | 'settings';
export type IntegrationStatus = {
  registered: boolean;
  userRegistered: boolean;
  machineRegistered: boolean;
  requiresElevation: boolean;
  needsRepair: boolean;
  canRepair: boolean;
  conflict: boolean;
  repairStatus: null | 'unchanged' | 'repaired';
  issues: string[];
  fileTypes: {
    extension: string;
    expectedProgId: string;
    currentProgId: string | null;
    state: 'dedicated' | 'generic' | 'other' | 'unknown';
  }[];
};

function validStatus(value: unknown): value is IntegrationStatus {
  if (!value || typeof value !== 'object') return false;
  const status = value as IntegrationStatus;
  if (
    ![
      'registered',
      'userRegistered',
      'machineRegistered',
      'requiresElevation',
      'needsRepair',
      'canRepair',
      'conflict',
    ].every(
      (key) => typeof (value as Record<string, unknown>)[key] === 'boolean',
    ) ||
    ![null, 'unchanged', 'repaired'].includes(status.repairStatus) ||
    !Array.isArray(status.issues) ||
    !status.issues.every((issue) => typeof issue === 'string') ||
    !Array.isArray(status.fileTypes) ||
    status.fileTypes.length !== 3
  )
    return false;
  return ['.md', '.markdown', '.txt'].every((extension) =>
    status.fileTypes.some(
      (file) =>
        file &&
        file.extension === extension &&
        typeof file.expectedProgId === 'string' &&
        (file.currentProgId === null ||
          typeof file.currentProgId === 'string') &&
        ['dedicated', 'generic', 'other', 'unknown'].includes(file.state),
    ),
  );
}

export function requestIntegration(
  bridge: FileBridge,
  operation: IntegrationOperation,
  signal: AbortSignal,
): Promise<IntegrationStatus> {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    let finished = false;
    const finish = (error?: string, result?: IntegrationStatus) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      bridge.removeEventListener('message', receive);
      signal.removeEventListener('abort', abort);
      if (error) reject(new Error(error));
      else resolve(result!);
    };
    const receive = (event: MessageEvent) => {
      const data = event.data;
      if (
        data?.type !== 'shell-integration-result' ||
        data.requestId !== requestId
      )
        return;
      if (typeof data.error === 'string' && data.error) finish(data.error);
      else if (validStatus(data.result)) finish(undefined, data.result);
      else finish('invalid-result');
    };
    const abort = () => finish('cancelled');
    const timer = setTimeout(
      () => finish('timeout'),
      operation === 'repair' ? 120000 : 15000,
    );
    bridge.addEventListener('message', receive);
    signal.addEventListener('abort', abort);
    if (signal.aborted) {
      abort();
      return;
    }
    try {
      bridge.postMessage(
        'shell-integration:' + JSON.stringify({ requestId, operation }),
      );
    } catch {
      finish('integration-error');
    }
  });
}
