import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Home from '../app/page';
import '../app/globals.css';
import '../app/settings-window.css';
import '../app/tools.css';
import '../app/editing-upgrade.css';
import '../app/interface-refresh.css';
import '../app/b4-shell.css';
import '../app/b4-dialogs.css';
import '../app/comparison-b4.css';
import '../app/compact-search.css';
import '../app/theme-colors.css';
import '../app/unified-workflow.css';
import '../app/malo-frame.css';
import '../app/malo-library.css';
import '../app/malo-desk.css';
import '../app/malo-edges.css';
import '../app/malo-source.css';
import '../app/malo-guard.css';
import '../app/malo-motion.css';
import '../app/malo-outline.css';
import '../app/malo-commands.css';
import '../app/malo-tasks.css';
import '../app/malo-settings.css';
import '../app/malo-objects.css';
import '../app/malo-selection.css';
import '../app/malo-replacements.css';
import '../app/malo-question.css';
import '../app/malo-caption-lists.css';
import '../app/malo-find.css';
import '../app/malo-bookmark.css';
import '../app/malo-notes.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Home />
  </StrictMode>,
);
