import { Routes } from '@angular/router';

export const CLIENT_ROUTES: Routes = [
  { path: '', title: 'Clients · Fyrway', loadComponent: () => import('./client-list.page').then((m) => m.ClientListPage) },
  { path: ':id', title: 'Client · Fyrway', loadComponent: () => import('./client-detail.page').then((m) => m.ClientDetailPage) },
  {
    path: ':id/projects/:projectId',
    title: 'Project billing · Fyrway',
    loadComponent: () => import('./client-project.page').then((m) => m.ClientProjectPage),
  },
];
