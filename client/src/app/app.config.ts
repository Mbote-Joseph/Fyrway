import { ApplicationConfig, inject, provideAppInitializer, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';
import { provideRouter, withComponentInputBinding, withInMemoryScrolling, withHashLocation } from '@angular/router';
import { routes } from './app.routes';
import { StoreService } from './core/data/store.service';
import { BackgroundService } from './core/services/background.service';
import { AppLockService } from './core/services/app-lock.service';
import { ThemeService } from './core/services/theme.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    // Hash location works identically under app:// (Electron), capacitor:// and http (dev).
    provideRouter(routes, withComponentInputBinding(), withHashLocation(), withInMemoryScrolling({ scrollPositionRestoration: 'top' })),
    provideAppInitializer(async () => {
      inject(ThemeService);
      const store = inject(StoreService);
      const bg = inject(BackgroundService);
      const lock = inject(AppLockService);
      await store.init();
      await lock.init();
      void bg.start();
    }),
  ],
};
