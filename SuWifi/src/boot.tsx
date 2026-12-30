import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {LucideProvider} from 'lucide-react';
import {ThemeProvider, TooltipProvider} from '@sukit/primitives';
import {StartupBoundary, StartupErrorView} from './StartupBoundary';
import {App} from './App';
import {createRuntime} from './runtime/createRuntime';
import {cachedTheme, loadTheme} from './runtime/preferences';

export async function bootApp(container: HTMLElement): Promise<void> {
  const root = createRoot(container);
  try {
    const runtime = await createRuntime();
    const {theme, pending} = await loadTheme(runtime);
    root.render(
      <StrictMode>
        <ThemeProvider defaultPreset={theme.preset} defaultMode={theme.mode} storageKey={null}>
          <TooltipProvider>
            <LucideProvider strokeWidth={1.65}>
              <StartupBoundary>
                <App runtime={runtime} closeAction={theme.closeAction} pendingTheme={pending} />
              </StartupBoundary>
            </LucideProvider>
          </TooltipProvider>
        </ThemeProvider>
      </StrictMode>,
    );
  } catch (error) {
    const fallback = cachedTheme();
    root.render(
      <StrictMode>
        <ThemeProvider defaultPreset={fallback.preset} defaultMode={fallback.mode} storageKey={null}>
          <TooltipProvider>
            <LucideProvider strokeWidth={1.65}>
              <StartupErrorView
                title="SuWifi 启动失败"
                detail={error instanceof Error ? error.message : String(error)}
              />
            </LucideProvider>
          </TooltipProvider>
        </ThemeProvider>
      </StrictMode>,
    );
  }
}
