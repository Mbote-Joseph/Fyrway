import { Routes } from '@angular/router';

export const NOTE_ROUTES: Routes = [
  { path: '', title: 'Notes · Fyrway', loadComponent: () => import('./notes.page').then((m) => m.NotesPage) },
  { path: ':id', title: 'Note · Fyrway', loadComponent: () => import('./note-detail.page').then((m) => m.NoteDetailPage) },
];
