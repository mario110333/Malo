import { resolve } from 'node:path';

/** Resolve a project file in the test runner before passing it into page.evaluate. */
export function vitePath(file: string) {
  return '/@fs/' + resolve(file).replaceAll('\\', '/');
}
