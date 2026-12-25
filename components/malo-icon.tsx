import { memo, useId } from 'react';
import type { CSSProperties } from 'react';

// Functional artwork 06. Each drawing keeps its own optical adjustments and weight.
// Parent buttons own the accessible name, focus and hit area.
const drawings = {
  '04-character-format': <g><path d="m6 7-5 5 5 5M18 7l5 5-5 5M15 3 9 21" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g>,
  '04-chevron-down': <g><path d="M5 9l7 7 7-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g>,
  '3A-linked': <g fill="none"><g transform="rotate(-45 12 12)" ><path d="M10.13 7.82H5.15A4.18 4.18 0 0 0 5.15 16.18H10.13" stroke="currentColor" strokeWidth="1.91" strokeLinecap="round" strokeLinejoin="round" fill="none" /><g transform="rotate(180 12 12)" ><path d="M10.13 7.82H5.15A4.18 4.18 0 0 0 5.15 16.18H10.13" stroke="currentColor" strokeWidth="1.91" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g><path d="M7.55 12h8.9" stroke="currentColor" strokeWidth="1.93" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g></g>,
  '3A-unlinked': <g fill="none"><g transform="rotate(-45 12 12)" ><path d="M8.36 7.82H5.06A4.18 4.18 0 1 0 5.06 16.18H8.36" stroke="currentColor" strokeWidth="1.91" strokeLinecap="round" strokeLinejoin="round" fill="none" /><g transform="rotate(180 12 12)" ><path d="M8.36 7.82H5.06A4.18 4.18 0 1 0 5.06 16.18H8.36" stroke="currentColor" strokeWidth="1.91" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g><path d="M12 7.2V4.8" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" fill="none" /><g transform="rotate(180 12 12)" ><path d="M12 7.2V4.8" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g></g></g>,
  '5A-collapse-sidebar': <g fill="none"><path d="M5.1 4.25h13.8a2.65 2.65 0 0 1 2.65 2.65v10.2a2.65 2.65 0 0 1-2.65 2.65H5.1a2.65 2.65 0 0 1-2.65-2.65V6.9a2.65 2.65 0 0 1 2.65-2.65ZM8.5 4.35v15.3" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" fill="none" /><path d="M16.52 9.24 13.76 12l2.76 2.76" stroke="currentColor" strokeWidth="1.94" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g>,
  '5A-expand-sidebar': <g fill="none"><path d="M5.1 4.25h13.8a2.65 2.65 0 0 1 2.65 2.65v10.2a2.65 2.65 0 0 1-2.65 2.65H5.1a2.65 2.65 0 0 1-2.65-2.65V6.9a2.65 2.65 0 0 1 2.65-2.65ZM8.5 4.35v15.3" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" fill="none" /><g transform="translate(30.04 0) scale(-1 1)" ><path d="M16.52 9.24 13.76 12l2.76 2.76" stroke="currentColor" strokeWidth="1.94" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g></g>,
  '6C-recognize-text': <g fill="none"><path d="M8.4 3.65H5.8q-2.15 0-2.15 2.15v2.6m12-4.75h2.55q2.15 0 2.15 2.15v2.6M3.65 15.6v2.6q0 2.15 2.15 2.15h2.6m7.25 0h2.55q2.15 0 2.15-2.15v-2.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" /><path d="M1.8 12h20.4M8.51 8.16h6.98m-6.98 7.68h4.73" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g>,
  '6C-select-region': <g fill="none"><path d="M8.12 3.75H5.6q-2 0-2 2v2.54m11.55-4.54h2.72q2 0 2 2v2.54M3.6 15.23v2.52q0 2.15 2.15 2.15h2.77" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" /><path d="M11.01 10.63 21.65 14.67 16.98 16.47l-2.01 4.73Z" stroke="currentColor" strokeWidth="1.67" strokeLinecap="round" strokeLinejoin="round" fill="none" /><path d="m17.09 16.55 4.36 4.36" stroke="currentColor" strokeWidth="1.67" strokeLinecap="round" strokeLinejoin="round" fill="none" /></g>,
  'alert11': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7.5v5.3m0 3.4v.2"/></g>,
  'arrowNext': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6"/></g>,
  'backref': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M20 5.25v7.25a4 4 0 0 1-4 4H4.25M9.1 11.65l-4.85 4.85 4.85 4.85"/></g>,
  'bold': <g fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M6.7 4.2H13a3.8 3.8 0 0 1 0 7.6H6.7ZM6.7 11.8h7.2a4 4 0 1 1 0 8H6.7Z"/></g>,
  'book9': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M12 6c-2.2-1.7-5.6-2.1-10-1v14c4.4-1.1 7.8-.7 10 1 2.2-1.7 5.6-2.1 10-1V5c-4.4-1.1-7.8-.7-10 1Zm0 0v14"/></g>,
  'bookmark-filled': <g fill="currentColor" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M7.6 3.5h8.8a1.6 1.6 0 0 1 1.6 1.6v15.4L12 16l-6 4.5V5.1a1.6 1.6 0 0 1 1.6-1.6z"/></g>,
  'bookmark-mark': <g fill="var(--malo-bookmark-fill,currentColor)" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M7.6 3.5h8.8a1.6 1.6 0 0 1 1.6 1.6v15.4L12 16l-6 4.5V5.1a1.6 1.6 0 0 1 1.6-1.6z"/></g>,
  'bookmark': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M7.6 3.5h8.8a1.6 1.6 0 0 1 1.6 1.6v15.4L12 16l-6 4.5V5.1a1.6 1.6 0 0 1 1.6-1.6z"/></g>,
  'bubble9': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-5 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 8v6m-3-3h6"/></g>,
  'clock': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M3 11a9 9 0 1 1 2 7m7-11v5l4 2M3 5v6h6"/></g>,
  'copy': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M9 7h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM4 16q-1 0-1-2V5q0-2 2-2h9q2 0 2 1"/></g>,
  'doc': <g fill="none" stroke="currentColor" strokeWidth="1.42" strokeLinecap="round" strokeLinejoin="round"><path d="M6.5 3h7l5.5 5.4v10.2a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm6.5.2V8a1 1 0 0 0 1 1h4.5M8.5 12.5h6.2M8.5 16h4.3"/></g>,
  'dots': <g fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h.8M12 12h.8M20 12h.8"/></g>,
  'down': <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M5 9l7 7 7-7"/></g>,
  'enlarge12': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M14 4h6v6m0-6-6 6M4 14v6h6m-6 0 6-6"/></g>,
  'exit': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M5 19 19 5M7 5h12v12"/></g>,
  'eye15': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12S5 5 12 5s10 7 10 7-3 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0"/></g>,
  'folder': <g fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7V6a2 2 0 0 1 2-2h4l2.4 2.7H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 9.7h18"/></g>,
  'hi': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="m5 14 11-11 5 5-11 11H5zM5 16l-2 2v2h4l2-2M13 6l5 5"/></g>,
  'italic': <g fill="none" stroke="currentColor" strokeWidth="2.15" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4.2h8M5 19.8h8M15 4.2 9 19.8"/></g>,
  'left': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M20 12H4m7-7-7 7 7 7"/></g>,
  'list': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5h.8M3 12h.8M3 19h.8M8.5 5h12M8.5 12h12M8.5 19h12"/></g>,
  'lock': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM8 10V7a4 4 0 1 1 8 0v3M12 14v3"/></g>,
  'min': <g fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h16"/></g>,
  'minus': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14"/></g>,
  'new9': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M13.5 3H6a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 6 21h12a1.5 1.5 0 0 0 1.5-1.5V9l-6-6Zm0 0v6h6M12 12v6m-3-3h6"/></g>,
  'next': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M9 5l7 7-7 7"/></g>,
  'notes6': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M5.5 3.5h13a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H11L6 22v-3.5h-.5A2.5 2.5 0 0 1 3 16V6a2.5 2.5 0 0 1 2.5-2.5Z M7 8.5h.5m3 0H17M7 13h.5m3 0H15"/></g>,
  'open9': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M3 18V5.8A1.8 1.8 0 0 1 4.8 4H10l2.6 3h5.6A1.8 1.8 0 0 1 20 8.8V10M3 18.4l2.3-6.2a2 2 0 0 1 1.9-1.3h13.5a1.1 1.1 0 0 1 1 1.5l-2.4 6.3A2 2 0 0 1 17.4 20H4.2A1.2 1.2 0 0 1 3 18.4Z"/></g>,
  'out9': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4M12 15V3m-5 5 5-5 5 5"/></g>,
  'pack9': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="m3 7 9-4.5L21 7v10l-9 4.5L3 17Zm0 0 9 4.5L21 7m-9 4.5v10M7.5 4.8l9 4.4"/></g>,
  'plus': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v16M4 12h16"/></g>,
  'prev15': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M15 6l-6 6 6 6"/></g>,
  'proof15': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5h18v14H3zM12 5v14M6 9h3m-3 4h3m6-4h3m-3 4h2"/></g>,
  'raw9': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/></g>,
  'redo': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="m16 5 5 5-5 5m5-5H10a5 5 0 0 0 0 10h3"/></g>,
  'restore': <g fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8H16V20H4zM8 8V4h12v12h-4"/></g>,
  'right': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h16m-7-7 7 7-7 7"/></g>,
  'search': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M17.4 10.4a7 7 0 1 1-14 0 7 7 0 1 1 14 0M16 16l4.9 4.9"/></g>,
  'shelf13': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4v16M8 4v16M12 6v14M15 5l5 14"/></g>,
  'sliders': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h4m4 0h8M4 17h9m4 0h3M12 7a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0ZM17 17a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0Z"/></g>,
  'spin': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a9 9 0 1 1-9-9"/></g>,
  'square': <g fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d="M4.5 4.5h15v15h-15z"/></g>,
  'stack11': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7l9-4 9 4-9 4-9-4ZM3 12l9 4 9-4M3 17l9 4 9-4"/></g>,
  'swap': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8h17l-4-4M21 16H4l4 4"/></g>,
  'thread13': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6l-6 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM7.5 8.5h9m-9 4h5"/></g>,
  'tick': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12l5 5 11-11"/></g>,
  'type15': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3h3l1 1 1-1h3m-4 1v16m-4 1h3l1-1 1 1h3M3 8h6m6 0h6M3 16h6m6 0h6"/></g>,
  'undo': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="m8 5-5 5 5 5M3 10h11a5 5 0 0 1 0 10h-3"/></g>,
  'up': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M5 15l7-7 7 7"/></g>,
  'x': <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M5 5l14 14M19 5L5 19"/></g>,
  'xwin': <g fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d="M4.5 4.5l15 15m0-15-15 15"/></g>,
};

const uses = {
  back: [['left', 19]], // 01
  forward: [['right', 19]], // 02
  history: [['clock', 18]], // 03
  tabs: [['down', 16]], // 04
  close: [['x', 15]], // 06
  lock: [['lock', 14]], // 07
  appMenu: [['down', 13]], // 08
  minimize: [['min', 16]], // 09
  maximize: [['square', 16]], // 10
  restore: [['restore', 16]], // 11
  closeWindow: [['xwin', 16]], // 12
  open: [['open9', 17]], // 13
  newFile: [['new9', 17]], // 14
  collapse: [['5A-collapse-sidebar', 18]], // 15
  expand: [['5A-expand-sidebar', 18]], // 16
  add: [['plus', 18]], // 17
  more: [['dots', 17]], // 18
  search: [['search', 16]], // 19
  folderNext: [['next', 13]], // 22
  folderOpen: [['down', 13]], // 23
  folder: [['folder', 16]], // 24
  file: [['doc', 16]], // 25
  notes: [['notes6', 18]], // 26
  library: [['shelf13', 16]], // 27
  annotation: [['thread13', 18]], // 28
  undo: [['undo', 18]], // 29
  redo: [['redo', 18]], // 30
  paragraph: [['down', 13]], // 31
  bold: [['bold', 17]], // 32
  italic: [['italic', 17]], // 33
  format: [['04-character-format', 17], ['04-chevron-down', 13]], // 34
  insert: [['plus', 16], ['down', 13]], // 35
  swap: [['swap', 16]], // 38
  unlinked: [['3A-unlinked', 17]], // 39
  linked: [['3A-linked', 17]], // 40
  paused: [['3A-unlinked', 17]], // 41
  linkMenu: [['down', 12]], // 42
  outline: [['list', 18]], // 43
  find: [['search', 17]], // 44
  bookmark: [['bookmark', 18]], // 46
  bookmarked: [['bookmark-filled', 18]], // 47
  zoomOut: [['minus', 15]], // 48
  zoomIn: [['plus', 15]], // 49
  document: [['down', 13]], // 50
  unlock: [['lock', 14]], // 51
  info: [['down', 15]], // 52
  backref: [['backref', 17]], // 53
  tickMark: [['bookmark-mark', 12]], // 55
  copy: [['copy', 16]], // 57
  highlight: [['hi', 16]], // 58
  comment: [['bubble9', 16]], // 59
  selectionMore: [['dots', 17]], // 61
  objectCopy: [['copy', 16]], // 62
  enlarge: [['enlarge12', 16]], // 63
  previousMatch: [['up', 16]], // 64
  nextMatch: [['down', 16]], // 65
  results: [['list', 17]], // 66
  findOptions: [['sliders', 17]], // 67
  closeFind: [['x', 15]], // 68
  prose: [['book9', 16]], // 71
  sourceMenu: [['down', 13]], // 72
  sourceOptions: [['raw9', 16], ['down', 13]], // 73
  preview: [['eye15', 17]], // 74
  sync: [['3A-linked', 16]], // 75
  unsync: [['3A-unlinked', 16]], // 76
  closePreview: [['x', 15]], // 77
  previousPage: [['prev15', 18]], // 78
  nextPage: [['arrowNext', 18]], // 79
  selectText: [['type15', 16]], // 80
  selectRegion: [['6C-select-region', 17]], // 81
  recognize: [['6C-recognize-text', 17]], // 82
  proof: [['proof15', 17]], // 83
  original: [['eye15', 17]], // 84
  busy: [['spin', 14]], // 85
  saved: [['tick', 15]], // 86
  failed: [['alert11', 16]], // 87
  returnOCR: [['6C-recognize-text', 16]], // 89
  returnExport: [['out9', 16]], // 90
  tasks: [['stack11', 17]], // 91
  returnImport: [['pack9', 16]], // 补
  // Single commands reuse the code mark without a drop-down indicator.
  formatMark: [['04-character-format', 17]],
  exit: [['exit', 16]],
} as const;

const colour = {
  '01-space-dark': (id: string) => (<svg aria-hidden="true" className="malo-dark-art" width="100%" height="100%" viewBox="0 0 40 40"><defs><linearGradient id={id + "-malo4-body-d"} gradientUnits="objectBoundingBox" x1=".09" y1=".05" x2=".82" y2=".94"><stop offset="0" stopColor="#93cae4"/><stop offset="0.24" stopColor="#649fd2"/><stop offset="0.45" stopColor="#417db7"/><stop offset="0.64" stopColor="#238c9e"/><stop offset="0.84" stopColor="#34af9c"/><stop offset="1" stopColor="#82d7b5"/></linearGradient><linearGradient id={id + "-malo4-edge-d"} gradientUnits="objectBoundingBox" x1=".24" y1=".97" x2=".7" y2=".03"><stop offset="0" stopColor="#39aa9e"/><stop offset="0.32" stopColor="#7be0c7"/><stop offset="0.71" stopColor="#bbeedc"/><stop offset="1" stopColor="#fffbd2"/></linearGradient><linearGradient id={id + "-malo4-silk-d"} gradientUnits="objectBoundingBox" x1=".38" y1=".06" x2=".32" y2=".93"><stop offset="0" stopColor="#f2fff7"/><stop offset="0.5" stopColor="#b3f1ea"/><stop offset="1" stopColor="#a0ecdc"/></linearGradient></defs><g transform="rotate(36 20 20)" ><path d="M19.35 1.95C27.06 1.95 32.64 9.82 32.64 20S26.88 38.05 19.15 38.05C11.37 38.05 5.48 30.08 5.48 20S11.62 1.95 19.35 1.95Z M19.94 5.73C14.28 5.73 9.72 11.93 9.72 20S14.09 34.48 19.64 34.48C25.2 34.48 28.54 28 28.54 20S25.34 5.73 19.94 5.73Z" fill={`url(#${id}-malo4-body-d)`} fillRule="evenodd"/><path d="M20.56 4.26C26.52 4.26 30.85 11.15 30.85 20S26.3 36.15 20.32 36.15C14.68 36.15 10.69 28.94 10.69 20.49S14.58 4.26 20.56 4.26Z M20.68 6.12C16.05 6.12 12.58 12.88 12.58 20.4S16.23 34.12 20.55 34.12C25.16 34.12 28.51 27.65 28.51 20S25.31 6.12 20.68 6.12Z" fill={`url(#${id}-malo4-edge-d)`} fillRule="evenodd"/><path d="M20.56 4.26C13.84 4.26 8.9 11.55 8.9 20.12S13.34 35.82 20.32 36.15C14.11 35.33 9.7 28.74 9.7 20.12S14.46 4.8 20.56 4.26Z" fill={`url(#${id}-malo4-silk-d)`} opacity=".86"/></g><g transform="translate(1.55 0.365) scale(0.95)" ><path d="M30.72 1.57Q30.99 .47 31.24 1.57C32.02 5.39 32.91 6.27 36.65 7.06Q37.83 7.31 36.65 7.56C32.9 8.36 32.02 9.27 31.24 13.12Q30.99 14.26 30.72 13.12C29.95 9.27 29.04 8.36 25.28 7.56Q24.15 7.31 25.28 7.06C29.04 6.27 29.95 5.39 30.72 1.57Z" fill="#fffee4" /></g></svg>),
  '01-space-light': (id: string) => (<svg aria-hidden="true" className="malo-light-art" width="100%" height="100%" viewBox="0 0 40 40"><defs><linearGradient id={id + "-malo4-body-l"} gradientUnits="objectBoundingBox" x1=".09" y1=".05" x2=".82" y2=".94"><stop offset="0" stopColor="#77bcdc"/><stop offset="0.22" stopColor="#458aba"/><stop offset="0.42" stopColor="#286799"/><stop offset="0.62" stopColor="#086c7b"/><stop offset="0.81" stopColor="#16897b"/><stop offset="1" stopColor="#6fb996"/></linearGradient><linearGradient id={id + "-malo4-edge-l"} gradientUnits="objectBoundingBox" x1=".24" y1=".97" x2=".7" y2=".03"><stop offset="0" stopColor="#0e746d"/><stop offset="0.29" stopColor="#38b9a8"/><stop offset="0.62" stopColor="#8cdfcf"/><stop offset="0.84" stopColor="#bdeed4"/><stop offset="1" stopColor="#fff8ba"/></linearGradient><linearGradient id={id + "-malo4-silk-l"} gradientUnits="objectBoundingBox" x1=".38" y1=".06" x2=".32" y2=".93"><stop offset="0" stopColor="#e2fff8"/><stop offset="0.5" stopColor="#9de3e5"/><stop offset="1" stopColor="#80d7bc"/></linearGradient></defs><g transform="rotate(36 20 20)" ><path d="M19.35 1.95C27.06 1.95 32.64 9.82 32.64 20S26.88 38.05 19.15 38.05C11.37 38.05 5.48 30.08 5.48 20S11.62 1.95 19.35 1.95Z M19.94 5.73C14.28 5.73 9.72 11.93 9.72 20S14.09 34.48 19.64 34.48C25.2 34.48 28.54 28 28.54 20S25.34 5.73 19.94 5.73Z" fill={`url(#${id}-malo4-body-l)`} fillRule="evenodd"/><path d="M20.56 4.26C26.52 4.26 30.85 11.15 30.85 20S26.3 36.15 20.32 36.15C14.68 36.15 10.69 28.94 10.69 20.49S14.58 4.26 20.56 4.26Z M20.68 6.12C16.05 6.12 12.58 12.88 12.58 20.4S16.23 34.12 20.55 34.12C25.16 34.12 28.51 27.65 28.51 20S25.31 6.12 20.68 6.12Z" fill={`url(#${id}-malo4-edge-l)`} fillRule="evenodd"/><path d="M20.56 4.26C13.84 4.26 8.9 11.55 8.9 20.12S13.34 35.82 20.32 36.15C14.11 35.33 9.7 28.74 9.7 20.12S14.46 4.8 20.56 4.26Z" fill={`url(#${id}-malo4-silk-l)`} opacity=".86"/></g><g transform="translate(1.55 0.365) scale(0.95)" ><path d="M30.72 1.57Q30.99 .47 31.24 1.57C32.02 5.39 32.91 6.27 36.65 7.06Q37.83 7.31 36.65 7.56C32.9 8.36 32.02 9.27 31.24 13.12Q30.99 14.26 30.72 13.12C29.95 9.27 29.04 8.36 25.28 7.56Q24.15 7.31 25.28 7.06C29.04 6.27 29.95 5.39 30.72 1.57Z" fill="#fffde3" /></g></svg>),
  '02-ai-16-dark': (id: string) => (<svg aria-hidden="true" className="malo-dark-art" width="100%" height="100%" viewBox="0 0 24 24"><defs><linearGradient id={id + "-malo4-star-d"} gradientUnits="objectBoundingBox" x1=".12" y1=".87" x2=".76" y2=".1"><stop offset="0" stopColor="#76b7ed"/><stop offset="0.33" stopColor="#55b9d6"/><stop offset="0.6" stopColor="#5ad2bc"/><stop offset="1" stopColor="#a8e1be"/></linearGradient><linearGradient id={id + "-malo4-core-d"} gradientUnits="objectBoundingBox" x1=".24" y1=".91" x2=".66" y2=".12"><stop offset="0" stopColor="#b8e7ed"/><stop offset="0.5" stopColor="#ddfff4"/><stop offset="1" stopColor="#f4ffdd"/></linearGradient></defs><path d="M10.2 3.29C10.46 2.16 11.49 2.16 11.79 3.29C13.39 9.13 14.47 9.95 19.74 11.42C20.87 11.72 20.87 12.82 19.74 13.12C14.46 14.58 13.39 15.54 11.79 21.35C11.49 22.49 10.46 22.49 10.2 21.35C8.69 15.54 7.38 14.49 2.15 13.12C1.02 12.82 1.02 11.72 2.15 11.42C7.4 10.04 8.69 9.1 10.2 3.29Z" fill={`url(#${id}-malo4-star-d)`} /><g transform="translate(0.55 0.615) scale(0.95)" ><path d="M10.98 6.18C11.84 10.13 13.24 11.55 16.94 12.26C13.3 13.04 11.9 14.46 10.98 18.53C10.18 14.61 8.89 13.18 5.09 12.26C8.91 11.5 10.22 10.16 10.98 6.18Z" fill={`url(#${id}-malo4-core-d)`} /></g><g transform="translate(-0.97 -0.23) scale(1.05)" ><path d="M18.94 1.56Q19.43 .04 19.9 1.56C20.43 3.32 20.8 3.65 22.47 4.16Q23.91 4.61 22.47 5.06C20.79 5.6 20.41 5.97 19.9 7.66Q19.43 9.22 18.94 7.66C18.44 5.97 18.09 5.6 16.39 5.06Q14.94 4.61 16.39 4.16C18.09 3.65 18.43 3.32 18.94 1.56Z" fill="#89dcbb" /></g></svg>),
  '02-ai-16-light': (id: string) => (<svg aria-hidden="true" className="malo-light-art" width="100%" height="100%" viewBox="0 0 24 24"><defs><linearGradient id={id + "-malo4-star-l"} gradientUnits="objectBoundingBox" x1=".12" y1=".87" x2=".76" y2=".1"><stop offset="0" stopColor="#306ab1"/><stop offset="0.32" stopColor="#107fa2"/><stop offset="0.6" stopColor="#078c83"/><stop offset="1" stopColor="#59b697"/></linearGradient><linearGradient id={id + "-malo4-core-l"} gradientUnits="objectBoundingBox" x1=".24" y1=".91" x2=".66" y2=".12"><stop offset="0" stopColor="#91d8e3"/><stop offset="0.5" stopColor="#dcfff0"/><stop offset="1" stopColor="#f0ffdc"/></linearGradient></defs><path d="M10.2 3.29C10.46 2.16 11.49 2.16 11.79 3.29C13.39 9.13 14.47 9.95 19.74 11.42C20.87 11.72 20.87 12.82 19.74 13.12C14.46 14.58 13.39 15.54 11.79 21.35C11.49 22.49 10.46 22.49 10.2 21.35C8.69 15.54 7.38 14.49 2.15 13.12C1.02 12.82 1.02 11.72 2.15 11.42C7.4 10.04 8.69 9.1 10.2 3.29Z" fill={`url(#${id}-malo4-star-l)`} /><g transform="translate(0.55 0.615) scale(0.95)" ><path d="M10.98 6.18C11.84 10.13 13.24 11.55 16.94 12.26C13.3 13.04 11.9 14.46 10.98 18.53C10.18 14.61 8.89 13.18 5.09 12.26C8.91 11.5 10.22 10.16 10.98 6.18Z" fill={`url(#${id}-malo4-core-l)`} /></g><g transform="translate(-0.97 -0.23) scale(1.05)" ><path d="M18.94 1.56Q19.43 .04 19.9 1.56C20.43 3.32 20.8 3.65 22.47 4.16Q23.91 4.61 22.47 5.06C20.79 5.6 20.41 5.97 19.9 7.66Q19.43 9.22 18.94 7.66C18.44 5.97 18.09 5.6 16.39 5.06Q14.94 4.61 16.39 4.16C18.09 3.65 18.43 3.32 18.94 1.56Z" fill="#188774" /></g></svg>),
  '02-ai-18-dark': (id: string) => (<svg aria-hidden="true" className="malo-dark-art" width="100%" height="100%" viewBox="0 0 24 24"><defs><linearGradient id={id + "-malo4-star-d"} gradientUnits="objectBoundingBox" x1=".12" y1=".87" x2=".76" y2=".1"><stop offset="0" stopColor="#76b7ed"/><stop offset="0.33" stopColor="#55b9d6"/><stop offset="0.6" stopColor="#5ad2bc"/><stop offset="1" stopColor="#a8e1be"/></linearGradient><linearGradient id={id + "-malo4-core-d"} gradientUnits="objectBoundingBox" x1=".24" y1=".91" x2=".66" y2=".12"><stop offset="0" stopColor="#b8e7ed"/><stop offset="0.5" stopColor="#ddfff4"/><stop offset="1" stopColor="#f4ffdd"/></linearGradient></defs><path d="M10.2 3.29C10.46 2.16 11.49 2.16 11.79 3.29C13.39 9.13 14.47 9.95 19.74 11.42C20.87 11.72 20.87 12.82 19.74 13.12C14.46 14.58 13.39 15.54 11.79 21.35C11.49 22.49 10.46 22.49 10.2 21.35C8.69 15.54 7.38 14.49 2.15 13.12C1.02 12.82 1.02 11.72 2.15 11.42C7.4 10.04 8.69 9.1 10.2 3.29Z" fill={`url(#${id}-malo4-star-d)`} /><path d="M10.98 6.18C11.84 10.13 13.24 11.55 16.94 12.26C13.3 13.04 11.9 14.46 10.98 18.53C10.18 14.61 8.89 13.18 5.09 12.26C8.91 11.5 10.22 10.16 10.98 6.18Z" fill={`url(#${id}-malo4-core-d)`} /><path d="M18.94 1.56Q19.43 .04 19.9 1.56C20.43 3.32 20.8 3.65 22.47 4.16Q23.91 4.61 22.47 5.06C20.79 5.6 20.41 5.97 19.9 7.66Q19.43 9.22 18.94 7.66C18.44 5.97 18.09 5.6 16.39 5.06Q14.94 4.61 16.39 4.16C18.09 3.65 18.43 3.32 18.94 1.56Z" fill="#89dcbb" /></svg>),
  '02-ai-18-light': (id: string) => (<svg aria-hidden="true" className="malo-light-art" width="100%" height="100%" viewBox="0 0 24 24"><defs><linearGradient id={id + "-malo4-star-l"} gradientUnits="objectBoundingBox" x1=".12" y1=".87" x2=".76" y2=".1"><stop offset="0" stopColor="#306ab1"/><stop offset="0.32" stopColor="#107fa2"/><stop offset="0.6" stopColor="#078c83"/><stop offset="1" stopColor="#59b697"/></linearGradient><linearGradient id={id + "-malo4-core-l"} gradientUnits="objectBoundingBox" x1=".24" y1=".91" x2=".66" y2=".12"><stop offset="0" stopColor="#91d8e3"/><stop offset="0.5" stopColor="#dcfff0"/><stop offset="1" stopColor="#f0ffdc"/></linearGradient></defs><path d="M10.2 3.29C10.46 2.16 11.49 2.16 11.79 3.29C13.39 9.13 14.47 9.95 19.74 11.42C20.87 11.72 20.87 12.82 19.74 13.12C14.46 14.58 13.39 15.54 11.79 21.35C11.49 22.49 10.46 22.49 10.2 21.35C8.69 15.54 7.38 14.49 2.15 13.12C1.02 12.82 1.02 11.72 2.15 11.42C7.4 10.04 8.69 9.1 10.2 3.29Z" fill={`url(#${id}-malo4-star-l)`} /><path d="M10.98 6.18C11.84 10.13 13.24 11.55 16.94 12.26C13.3 13.04 11.9 14.46 10.98 18.53C10.18 14.61 8.89 13.18 5.09 12.26C8.91 11.5 10.22 10.16 10.98 6.18Z" fill={`url(#${id}-malo4-core-l)`} /><path d="M18.94 1.56Q19.43 .04 19.9 1.56C20.43 3.32 20.8 3.65 22.47 4.16Q23.91 4.61 22.47 5.06C20.79 5.6 20.41 5.97 19.9 7.66Q19.43 9.22 18.94 7.66C18.44 5.97 18.09 5.6 16.39 5.06Q14.94 4.61 16.39 4.16C18.09 3.65 18.43 3.32 18.94 1.56Z" fill="#188774" /></svg>),
};

const pairs = {
  space: ['01-space',36],
  searchAI: ['02-ai-16',16],
  selectionAI: ['02-ai-16',16],
  returnAI: ['02-ai-16',16],
  ai: ['02-ai-18',18],
} as const;

export type MaloSymbol = keyof typeof uses | keyof typeof pairs;
type Props = { name: MaloSymbol; size?: number | string; className?: string; style?: CSSProperties };

export const MaloIcon = memo(function MaloIcon({ name, size, className = '', style }: Props) {
  const id = useId();
  if (name in pairs) {
    const [art, base] = pairs[name as keyof typeof pairs];
    const length = size ?? base;
    return <span data-symbol={name} aria-hidden="true" className={'malo-art ' + className}
      style={{ ...style, width: length, height: length }}>
      {colour[`${art}-light`](id)}
      {colour[`${art}-dark`](id)}
    </span>;
  }
  return <>{uses[name as keyof typeof uses].map(([key, base]) =>
    <svg key={key} className={'malo-icon ' + className} data-symbol={name} style={{ width:size ?? base, height:size ?? base, ...style }}
      width={size ?? base} height={size ?? base} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {drawings[key]}
    </svg>
  )}</>;
});
