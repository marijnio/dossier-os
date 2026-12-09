import { useEffect } from 'react';
import { useOsStore } from './store/useOsStore';
import { startPlayerRemoteBridge } from './engine/remoteBridge';
import { Desktop } from './components/desktop/Desktop';
import { LoginScreen } from './components/auth/LoginScreen';
import { ScenarioSetupScreen } from './components/auth/ScenarioSetupScreen';
import { StartScreen } from './components/auth/StartScreen';
import { RemoteDirectorPage } from './components/remote/RemoteDirectorPage';

function isDirectorRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const normalized = window.location.pathname.replace(/\/+$/, '') || '/';
  return normalized.endsWith('/director');
}

export default function App() {
  const directorMode = isDirectorRoute();
  const appPhase = useOsStore((s) => s.appPhase);
  const appLocale = useOsStore((s) => s.appLocale);
  const initApp = useOsStore((s) => s.initApp);

  useEffect(() => {
    if (directorMode) return;
    void initApp();
    const stopBridge = startPlayerRemoteBridge();
    return () => {
      stopBridge();
    };
  }, [directorMode, initApp]);

  useEffect(() => {
    document.documentElement.lang = appLocale;
  }, [appLocale]);

  if (directorMode) return <RemoteDirectorPage />;
  if (appPhase === 'desktop') return <Desktop />;
  if (appPhase === 'start') return <StartScreen />;
  if (appPhase === 'scenario_setup') return <ScenarioSetupScreen />;
  return <LoginScreen />;
}
