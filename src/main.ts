// Entry point. The app shell (issue #30) replaces this placeholder.
export const APP_NAME = 'Winter Driving';

const app = document.querySelector<HTMLElement>('#app');
if (app) {
  app.dataset['ready'] = 'true';
}
