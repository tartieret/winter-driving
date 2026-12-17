// Entry point. The app shell (issue #31) replaces this placeholder.
export const APP_NAME = 'Winter Driving';

const app = document.querySelector<HTMLElement>('#app');
if (app) {
  app.dataset['ready'] = 'true';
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
