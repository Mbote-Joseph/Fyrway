import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';

/**
 * App routes: show the welcome / sign-in screen first until the person signs in or chooses
 * "on this device". Synchronous once the session is loaded, so in-app navigation adds no delay.
 */
export const welcomeGate: CanActivateFn = () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const decide = () => (!auth.isSignedIn() && !auth.offline() ? router.createUrlTree(['/welcome']) : true);
  return auth.initialized ? decide() : auth.init().then(decide);
};

/** /welcome: signed-in people go straight to Today. */
export const signedOutOnly: CanActivateFn = () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const decide = () => (auth.isSignedIn() ? router.createUrlTree(['/today']) : true);
  return auth.initialized ? decide() : auth.init().then(decide);
};
