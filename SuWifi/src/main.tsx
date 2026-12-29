import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {ThemeProvider, TooltipProvider} from '@sukit/primitives';
import '@sukit/workbench/styles.css';
import './styles/app.css';
import {StartupBoundary} from './StartupBoundary';
import {App} from './App';
import {createRuntime} from './runtime/createRuntime';
import {loadTheme, themeKey} from './runtime/preferences';

const root = createRoot(document.getElementById('root')!);
try {
  const runtime = await createRuntime();
  const theme = await loadTheme(runtime);
  root.render(
    <StrictMode>
      <StartupBoundary>
        <ThemeProvider defaultPreset={theme.preset} defaultMode={theme.mode} storageKey={themeKey}>
          <TooltipProvider>
            <App runtime={runtime} />
          </TooltipProvider>
        </ThemeProvider>
      </StartupBoundary>
    </StrictMode>,
  );
} catch (error) {
  root.render(<main className="wifi-shell" role="alert"><h1>SuWifi 启动失败</h1>
    <p>{error instanceof Error ? error.message : String(error)}</p></main>);
}
