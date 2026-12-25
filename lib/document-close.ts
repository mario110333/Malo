export type CloseAction = 'save' | 'saveAs' | 'discard' | 'keep';
export type CloseChoice = CloseAction | 'cancel' | { actions: ReadonlyMap<string,CloseAction>; keepNotes?:boolean };
export type CloseActivity = { name:string; state:string; documentId?:string; blocking?:boolean };
export type CloseSaveProgress = {
  documentId: string;
  name: string;
  index: number;
  total: number;
  saved: number;
  completedIds?: string[];
  status: 'saving' | 'stopped' | 'protecting';
};
