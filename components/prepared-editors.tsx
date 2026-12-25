import {Component,lazy,type ComponentProps,type ReactNode} from 'react';
import type {EditingViewport} from '@/lib/editing-viewport';
import {
  createEditorSwitchTicket,
  getEditorState,
  failEditorSwitch,
  pruneEditorSessions,
  settleEditorInput,
  seedEditorHistory,
  waitForEditorSwitch,
  cancelEditorSwitch,
  type EditorKind,
  type EditorSwitchTicket,
} from '@/lib/editor-session';
let visualModule:typeof import('./visual-editor')|undefined;
let markdownModule:typeof import('./markdown-editor')|undefined;
let visualTask:Promise<typeof import('./visual-editor')>|undefined;
let markdownTask:Promise<typeof import('./markdown-editor')>|undefined;
export function loadVisualEditor(){
 return visualTask??=import('./visual-editor').then(module=>{visualModule=module;return module;}).catch(error=>{visualTask=undefined;throw error;});
}
export function loadMarkdownEditor(){
 return markdownTask??=import('./markdown-editor').then(module=>{markdownModule=module;return module;}).catch(error=>{markdownTask=undefined;throw error;});
}
export {pruneEditorSessions,waitForEditorSwitch,cancelEditorSwitch};
export type {EditorKind,EditorSwitchTicket};
export type EditorSwitchResult =
  | {ok:true;value:string;ticket:EditorSwitchTicket;sourceLine:number;targetViewport?:EditingViewport}
  | {ok:false;error:string};
export async function prepareEditorSwitch({documentId,documentIds,from,to,value}: {
  documentId:string;
  documentIds:readonly string[];
  from:EditorKind;
  to:EditorKind;
  value:string;
}):Promise<EditorSwitchResult>{
  if(!documentId||!documentIds.includes(documentId)||from===to||typeof value!=='string')
    return {ok:false,error:'编辑器目标无效，请重试。'};
  pruneEditorSessions(documentIds);
  try{
    if(to==='visual')await loadVisualEditor();else await loadMarkdownEditor();
    for(let attempt=0;attempt<2;attempt++){
      const snapshot=await settleEditorInput(from,documentId);
      // The active view remains mounted throughout target parsing. A fresh
      // snapshot after parsing catches an edit made during async preparation.
      if(to==='visual' && !snapshot.literal)visualModule!.prepareVisualDocument(snapshot.value,true);
      const checked=await settleEditorInput(from,documentId);
      if(checked.value!==snapshot.value)continue;
      checked.save();
      if(!getEditorState(to,documentId)){
        const previous=checked.undoValue?.();
        if(previous!==undefined)seedEditorHistory(to,documentId,checked.value,previous);
      }
      const sourceLine=checked.sourceLine??1;
      return {ok:true,value:checked.value,ticket:createEditorSwitchTicket(documentId,to,checked.value,checked.sourceSelection),
        sourceLine,targetViewport:to==='visual'?{sourceLine,top:0,y:20}:undefined};
    }
    return {ok:false,error:'正文仍在变化，请稍后重试切换。'};
  }catch(error){
    return {ok:false,error:error instanceof Error?error.message:'编辑器交接失败，请重试。'};
  }
}
const LazyVisual=lazy(loadVisualEditor),LazyMarkdown=lazy(loadMarkdownEditor);
class EditorMountBoundary extends Component<{
  kind:EditorKind;
  documentId:string;
  t:(key:string)=>string;
  children:ReactNode;
},{error:Error|null}>{
  state={error:null};
  static getDerivedStateFromError(error:Error){return {error};}
  componentDidCatch(){failEditorSwitch(this.props.kind,this.props.documentId);}
  render(){
    if(this.state.error)return <div className="editor-load-error" role="alert">
      <p>{this.props.t('编辑器加载失败，草稿已保留。')}</p>
      <button type="button" onClick={()=>this.setState({error:null})}>{this.props.t('重试加载编辑器')}</button>
    </div>;
    return this.props.children;
  }
}
// A resolved module renders directly: React.lazy otherwise suspends once even
// when its import promise has already resolved.
export function VisualEditor(props:ComponentProps<typeof import('./visual-editor').default>){
 const Editor=visualModule?.default??LazyVisual;
 return <EditorMountBoundary kind="visual" documentId={props.documentId} t={props.t}><Editor {...props}/></EditorMountBoundary>;
}
export function MarkdownEditor(props:ComponentProps<typeof import('./markdown-editor').default>){
 const Editor=markdownModule?.default??LazyMarkdown;
 return <EditorMountBoundary kind="source" documentId={props.documentId} t={props.t}><Editor {...props}/></EditorMountBoundary>;
}

