import type { Dispatch, SetStateAction, CSSProperties } from 'react';
import type {
  Annotation,
  AnnotationColor,
  TextAnchor,
  CustomAnnotationColor,
} from '@/lib/annotations';
import type { BodyActivationRequest } from '@/hooks/use-body-activation';
import type { AnnotationNavigation } from '@/hooks/use-annotations';
import type { EditingViewport } from '@/lib/editing-viewport';
import type { TocItem } from '@/lib/markdown';
export type VisualEditorProps = {
  markdownEnabled?: boolean;
  onInsertImage?: (documentId: string, file?: File) => Promise<string | null>;
  setAnnotations: Dispatch<SetStateAction<Annotation[]>>;
  toolbarTarget?: HTMLElement | null;
  annotationNamespace?: string;
  onAnnotationNavigation?: (navigation: AnnotationNavigation | null) => void;
  outlinePrefix?: string;
  foldContext?: string;
  onOutline?: (toc: TocItem[]) => void;
  compact?: boolean;
  viewport?: EditingViewport;
  documentId: string;
  value: string;
  savedValue: string;
  active: boolean;
  locked?: boolean;
  dark: boolean;
  assetRoot?: string;
  imageDocumentPath?: string;
  style: CSSProperties;
  t: (key: string) => string;
  onChange: (value: string, id: string) => void;
  annotations: Annotation[];
  colors: CustomAnnotationColor[];

  highlightColor: AnnotationColor;
  onHighlightColor: (color: AnnotationColor) => void;
  onOpenThread?: (id:string)=>void;
  onComment: (anchor: TextAnchor, note: string) => void;
  selectionRequest?: (BodyActivationRequest & { documentId: string; background?: boolean }) | null;
};

export type VisualInsertDialogState = {
  kind: 'link' | 'image' | 'special' | 'code';
  inlineFormula?: boolean;
  existing?: boolean;
  value: string;
  text?: string;
  language?: string;
  pos?: number;
  original?: string;
};
