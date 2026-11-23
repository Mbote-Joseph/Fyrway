import { Routes } from '@angular/router';
import { signedOutOnly, welcomeGate } from './features/auth/auth.guards';

/** All feature areas are lazy-loaded. */
export const routes: Routes = [
  // Full-screen account pages (no app shell).
  { path: 'welcome', title: 'Welcome · Fyrway', canActivate: [signedOutOnly], loadComponent: () => import('./features/auth/welcome.page').then((m) => m.WelcomePage) },
  { path: 'auth/callback', title: 'Signing in · Fyrway', loadComponent: () => import('./features/auth/auth-callback.page').then((m) => m.AuthCallbackPage) },
  {
    path: '',
    canActivateChild: [welcomeGate],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'today' },
      { path: 'today', title: 'Today · Fyrway', loadComponent: () => import('./features/today/today.page').then((m) => m.TodayPage) },
      { path: 'inbox', title: 'Inbox · Fyrway', loadComponent: () => import('./features/inbox/inbox.page').then((m) => m.InboxPage) },
      { path: 'projects', loadChildren: () => import('./features/projects/projects.routes').then((m) => m.PROJECT_ROUTES) },
      { path: 'tasks', loadChildren: () => import('./features/tasks/tasks.routes').then((m) => m.TASK_ROUTES) },
      { path: 'calendar', title: 'Calendar · Fyrway', loadComponent: () => import('./features/calendar/calendar.page').then((m) => m.CalendarPage) },
      { path: 'notes', loadChildren: () => import('./features/notes/notes.routes').then((m) => m.NOTE_ROUTES) },
      { path: 'files', title: 'Files · Fyrway', loadComponent: () => import('./features/files/files.page').then((m) => m.FilesPage) },
      { path: 'clients', loadChildren: () => import('./features/clients/clients.routes').then((m) => m.CLIENT_ROUTES) },
      { path: 'invoices', loadChildren: () => import('./features/invoices/invoices.routes').then((m) => m.INVOICE_ROUTES) },
      { path: 'reports', loadChildren: () => import('./features/reports/reports.routes').then((m) => m.REPORT_ROUTES) },
      { path: 'learning', loadChildren: () => import('./features/learning/learning.routes').then((m) => m.LEARNING_ROUTES) },
      { path: 'settings', loadChildren: () => import('./features/settings/settings.routes').then((m) => m.SETTINGS_ROUTES) },
      { path: 'milestones/:id', loadComponent: () => import('./shared/ui/milestone-redirect.page').then((m) => m.MilestoneRedirectPage) },
      { path: 'search', title: 'Search · Fyrway', loadComponent: () => import('./features/search/search.page').then((m) => m.SearchPage) },
      { path: '**', title: 'Not found · Fyrway', loadComponent: () => import('./shared/ui/not-found.page').then((m) => m.NotFoundPage) },
    ],
  },
];
