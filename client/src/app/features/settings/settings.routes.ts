import { Routes } from '@angular/router';
import { SettingsShellComponent } from './settings-shell.component';

export const SETTINGS_ROUTES: Routes = [
  {
    path: '',
    component: SettingsShellComponent,
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'general' },
      { path: 'general', title: 'General · Settings · Fyrway', loadComponent: () => import('./general.page').then((m) => m.GeneralSettingsPage) },
      { path: 'workspace', title: 'Workspace · Settings · Fyrway', loadComponent: () => import('./workspace.page').then((m) => m.WorkspaceSettingsPage) },
      { path: 'invoicing', title: 'Invoicing · Settings · Fyrway', loadComponent: () => import('./invoicing.page').then((m) => m.InvoicingSettingsPage) },
      { path: 'reminders', title: 'Reminders · Settings · Fyrway', loadComponent: () => import('./reminders-settings.page').then((m) => m.RemindersSettingsPage) },
      { path: 'account', title: 'Account · Settings · Fyrway', loadComponent: () => import('./account.page').then((m) => m.AccountSettingsPage) },
      { path: 'sync', title: 'Sync & account · Settings · Fyrway', loadComponent: () => import('./sync-settings.page').then((m) => m.SyncSettingsPage) },
      { path: 'people', title: 'People · Settings · Fyrway', loadComponent: () => import('./people.page').then((m) => m.PeopleSettingsPage) },
      { path: 'data', title: 'Data · Settings · Fyrway', loadComponent: () => import('./data.page').then((m) => m.DataSettingsPage) },
      { path: 'trash', title: 'Trash · Settings · Fyrway', loadComponent: () => import('./trash.page').then((m) => m.TrashPage) },
      { path: 'about', title: 'About · Settings · Fyrway', loadComponent: () => import('./about.page').then((m) => m.AboutSettingsPage) },
      { path: '**', redirectTo: 'general' },
    ],
  },
];
