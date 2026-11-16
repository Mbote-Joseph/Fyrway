import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';
import { appConfig } from './app/app.config';
import { PLATFORM } from './app/core/platform/platform';
import { detectPlatform } from './app/core/platform/platform.factory';

detectPlatform()
  .then((platform) => {
    document.documentElement.classList.add(`platform-${platform.kind}`);
    return bootstrapApplication(App, { ...appConfig, providers: [...appConfig.providers, { provide: PLATFORM, useValue: platform }] });
  })
  .catch((err) => {
    console.error(err);
    const el = document.getElementById('boot-error');
    if (el) {
      el.hidden = false;
      el.textContent = `Fyrway could not start: ${err instanceof Error ? err.message : String(err)}. Your data is unchanged.`;
    }
  });
