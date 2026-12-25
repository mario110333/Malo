/** Both document readers use the same lazy diagram renderer and source disclosure. */
export function mermaidMarkup(escapedSource:string, sourceAttributes='') {
  return '<div class="mermaid-block"'+sourceAttributes+'><div class="mermaid-output"></div><details class="mermaid-source"><summary data-reader-label="图表源码">Mermaid</summary><pre><code>'+escapedSource+'</code></pre></details></div>';
}
