// Entry point: the app shell (src/app/app.ts) on the default page, development views behind flags.
// Until one of them takes over, #app shows index.html's loading screen (issue #167).
// The development views ship in the production build on purpose: the browser tests and the release QA
// open them on a production build (docs/owner-review.md, R49). They read only their own URL flags.

const app = document.querySelector<HTMLElement>('#app');
if (app) {
  app.dataset['ready'] = 'true';
  const params = new URLSearchParams(window.location.search);
  // The app shell, loaded on demand so the development views below stay small.
  if (!params.has('scene') && !params.has('worker') && !params.has('replay')) {
    void import('./app/app').then(({ startApp }) => {
      startApp(app);
    });
  }
  // Development view of the 3D scene, loaded on demand so the default page stays small.
  if (new URLSearchParams(window.location.search).has('scene')) {
    void import('./render/devScene').then(({ startDevScene }) => {
      startDevScene(app, window.location.search);
    });
  }
  // Development view of the replay viewer on a synthetic 90 s drive (tests/e2e/replay.spec.ts).
  if (params.has('replay')) {
    void import('./render/devReplay').then(({ startDevReplay }) => {
      startDevReplay(app, window.location.search);
    });
  }
  // Development check of the physics worker's real step rate (tests/e2e/worker.spec.ts). It adds
  // to the page, so the loading screen of index.html goes first (the other views replace it).
  if (new URLSearchParams(window.location.search).has('worker')) {
    app.querySelector('[data-boot-screen]')?.remove();
    void import('./worker/devRateCheck').then(({ startWorkerRateCheck }) => {
      startWorkerRateCheck(app, window.location.search);
    });
  }
}
