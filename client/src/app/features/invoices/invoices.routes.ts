import { Routes } from '@angular/router';

export const INVOICE_ROUTES: Routes = [
  { path: '', title: 'Invoices · Fyrway', loadComponent: () => import('./invoice-list.page').then((m) => m.InvoiceListPage) },
  { path: 'new', title: 'New invoice · Fyrway', loadComponent: () => import('./invoice-new.page').then((m) => m.InvoiceNewPage) },
  { path: ':id', title: 'Invoice · Fyrway', loadComponent: () => import('./invoice-editor.page').then((m) => m.InvoiceEditorPage) },
];
