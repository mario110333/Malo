/** Positions are one-based lines in the captured source, never display labels. */
export type ExportResourceLocation = { line: number; kind: 'image' | 'definition' | 'formula' | 'diagram' | 'link' | 'table' };
export type ExportResourceIssue = { source: string; locations: ExportResourceLocation[]; structured?: { materialId: string; blockId: string; sources: import('./document-intelligence').SourceLocation[] } };
