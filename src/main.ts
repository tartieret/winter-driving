// Entry point: the app shell (src/app/app.ts) on the default page, development views behind flags.
// Until one of them takes over, #app shows index.html's loading screen (issue #167).
// The development views ship in the production build on purpose: the browser tests and the release QA
// open them on a production build (docs/owner-review.md, R49). They read only their own URL flags.

/**
 * Shown in place of "Loading..." when a part of the app fails to download or start (offline, or a
 * stale cache after an update; owner-review R60). It lives here, not in src/ui/strings.ts, because
 * it must show when the other chunks cannot load.
 */
const LOAD_FAILED = 'Winter Driving could not load. Check your connection, then reload the page.';

/** Puts the load failure where the loading line was, or under whatever the page shows. */
function showLoadFailure(root: HTMLElement, error: unknown): void {
  console.error(error);
  root.dataset['loadFailed'] = 'true';
  const boot = root.querySelector('[data-boot-screen]');
  boot?.querySelector('progress')?.remove();
  const status = boot?.querySelector<HTMLElement>('[role="status"]');
  if (status) {
    status.textContent = LOAD_FAILED;
    status.classList.add('menu-warning');
    return;
  }
  const line = document.createElement('p');
  line.className = 'menu-warning';
  line.setAttribute('role', 'alert');
  line.textContent = LOAD_FAILED;
  root.append(line);
}

const app = document.querySelector<HTMLElement>('#app');
if (app) {
  app.dataset['ready'] = 'true';
  const params = new URLSearchParams(window.location.search);
  // The app shell, loaded on demand so the development views below stay small.
  if (!params.has('scene') && !params.has('worker') && !params.has('replay')) {
    import('./app/app')
      .then(({ startApp }) => {
        startApp(app);
      })
      .catch((error: unknown) => showLoadFailure(app, error));
  }
  // Development view of the 3D scene, loaded on demand so the default page stays small.
  if (new URLSearchParams(window.location.search).has('scene')) {
    import('./render/devScene')
      .then(({ startDevScene }) => {
        startDevScene(app, window.location.search);
      })
      .catch((error: unknown) => showLoadFailure(app, error));
  }
  // Development view of the replay viewer on a synthetic 90 s drive (tests/e2e/replay.spec.ts).
  if (params.has('replay')) {
    import('./render/devReplay')
      .then(({ startDevReplay }) => {
        startDevReplay(app, window.location.search);
      })
      .catch((error: unknown) => showLoadFailure(app, error));
  }
  // Development check of the physics worker's real step rate (tests/e2e/worker.spec.ts). It adds
  // to the page, so the loading screen of index.html goes first (the other views replace it).
  if (new URLSearchParams(window.location.search).has('worker')) {
    app.querySelector('[data-boot-screen]')?.remove();
    import('./worker/devRateCheck')
      .then(({ startWorkerRateCheck }) => {
        startWorkerRateCheck(app, window.location.search);
      })
      .catch((error: unknown) => showLoadFailure(app, error));
  }
}
