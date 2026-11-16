import { Routes } from '@angular/router';

export const TASK_ROUTES: Routes = [
  { path: '', title: 'Tasks · Fyrway', loadComponent: () => import('./tasks.page').then((m) => m.TasksPage) },
  { path: ':id', title: 'Task · Fyrway', loadComponent: () => import('./task-detail.page').then((m) => m.TaskDetailPage) },
];
