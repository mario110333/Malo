import type { LinkDescriptor } from './markdown-link-target';
export type LocalLinkCommand = { documentId: string; descriptor: LinkDescriptor; intent: 'follow' | 'menu'; userEvent: Event };
export function requestLocalLinkCommand(command: LocalLinkCommand) {
  if (command.userEvent.isTrusted) window.dispatchEvent(new CustomEvent<LocalLinkCommand>('malo-link-command', { detail: command }));
}
