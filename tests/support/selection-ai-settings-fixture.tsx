import { createRoot } from 'react-dom/client';
import { AiServiceSettings } from '../../components/ai-service-settings';
import { AiToolSettings } from '../../components/ai-tool-settings';

// Isolate a simulated WebView bridge from the product's real host selection.
export function mountAiSettings() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const toolEditor = new URLSearchParams(location.search).has('tools');
  createRoot(container).render(toolEditor
    ? <AiToolSettings t={text => text}/>
    : <AiServiceSettings t={text => text} />);
}
mountAiSettings();
