// Entry point: the app shell (src/app/app.ts) on the default page, development views behind flags.

const app = document.querySelector<HTMLElement>('#app');
if (app) {
  app.dataset['ready'] = 'true';
  const params = new URLSearchParams(window.location.search);
  // The app shell, loaded on demand so the development views below stay small.
  if (!params.has('scene') && !params.has('worker')) {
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
  // Development check of the physics worker's real step rate (tests/e2e/worker.spec.ts).
  if (new URLSearchParams(window.location.search).has('worker')) {
    void import('./worker/devRateCheck').then(({ startWorkerRateCheck }) => {
      startWorkerRateCheck(app, window.location.search);
    });
  }
}
