import React, { useCallback, useEffect, useState } from 'react';
import type { LoadedShotlist, OpenedPackage, RecentCaptureItem } from './types';
import {
  approveShot,
  listRecentCaptures,
  loadShotlistByPath,
  openPackageByDir,
  pingStudio,
} from './bridge';
import { HomeView } from './components/HomeView';
import { ShotlistView } from './components/ShotlistView';
import { Workbench } from './components/Workbench';

type ViewMode =
  | { kind: 'home' }
  | { kind: 'shotlist'; loaded: LoadedShotlist; pkg: OpenedPackage | null }
  | { kind: 'workbench'; pkg: OpenedPackage; shotlistContext?: { loaded: LoadedShotlist; index: number; total: number } };

export const App: React.FC = () => {
  const [view, setView] = useState<ViewMode>({ kind: 'home' });
  const [recent, setRecent] = useState<RecentCaptureItem[]>([]);
  // Returning to the shotlist may keep the same package open for another edit.
  const reader = view.kind === 'home' ? null : view.pkg?.reader;
  useEffect(() => () => { void reader?.close(); }, [reader]);

  const refreshRecent = useCallback(async () => {
    const items = await listRecentCaptures();
    setRecent(items);
  }, []);

  useEffect(() => {
    refreshRecent();
    pingStudio().then(async ({ initialShotlist }) => {
      if (initialShotlist) {
        try {
          const loaded = await loadShotlistByPath(initialShotlist);
          setView({ kind: 'shotlist', loaded, pkg: null });
        } catch {
          // Ignore unreadable startup shotlist
        }
      }
    });

    let unlistenFinish: (() => void) | undefined;
    let unlistenDeeplink: (() => void) | undefined;
    if (window.__TAURI__?.event?.listen) {
      window.__TAURI__.event
        .listen('clickcapture://recording-finished', async (ev) => {
          const p = ev?.payload;
          if (!p?.packageDir) return;
          const opened = await openPackageByDir(p.packageDir, p.baseUrl);
          opened.cameraFailed = p.cameraFailed === true;
          refreshRecent();
          setView((prev) => {
            if (prev.kind === 'shotlist') {
              return { ...prev, pkg: opened };
            }
            return { kind: 'workbench', pkg: opened };
          });
        })
        .then((fn) => {
          unlistenFinish = fn;
        });

      window.__TAURI__.event
        .listen('clickcapture://shotlist-deeplink', async (ev) => {
          const path = ev?.payload?.path;
          if (!path) return;
          try {
            const loaded = await loadShotlistByPath(path);
            setView({ kind: 'shotlist', loaded, pkg: null });
          } catch {
            // Ignore
          }
        })
        .then((fn) => {
          unlistenDeeplink = fn;
        });
    }
    return () => {
      unlistenFinish?.();
      unlistenDeeplink?.();
    };
  }, [refreshRecent]);

  if (view.kind === 'shotlist') {
    return (
      <ShotlistView
        loaded={view.loaded}
        activePackage={view.pkg}
        onUpdateShotlist={(loaded) => setView({ kind: 'shotlist', loaded, pkg: null })}
        onOpenForPolish={(pkg, index, total) =>
          setView({ kind: 'workbench', pkg, shotlistContext: { loaded: view.loaded, index, total } })
        }
        onBackHome={() => {
          refreshRecent();
          setView({ kind: 'home' });
        }}
      />
    );
  }

  if (view.kind === 'workbench') {
    const ctx = view.shotlistContext;
    const shotBadge = ctx ? `采录单 ${ctx.index + 1}/${ctx.total}` : null;
    return (
      <Workbench
        pkg={view.pkg}
        shotBadge={shotBadge}
        onApproveShotlist={
          ctx
            ? async () => {
                const shot = ctx.loaded.shotlist.shots[ctx.index];
                if (!shot) return;
                const updated = await approveShot(ctx.loaded.filePath, shot.shotId, view.pkg.packageDir);
                setView({ kind: 'shotlist', loaded: updated, pkg: null });
              }
            : undefined
        }
        onBack={() => {
          if (ctx) {
            setView({ kind: 'shotlist', loaded: ctx.loaded, pkg: view.pkg });
          } else {
            refreshRecent();
            setView({ kind: 'home' });
          }
        }}
      />
    );
  }

  return (
    <HomeView
      recent={recent}
      onOpenPackage={(pkg) => setView({ kind: 'workbench', pkg })}
      onOpenShotlist={(loaded) => setView({ kind: 'shotlist', loaded, pkg: null })}
      onRefreshRecent={refreshRecent}
    />
  );
};

export default App;
