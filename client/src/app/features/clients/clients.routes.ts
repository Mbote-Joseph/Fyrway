import { Routes } from '@angular/router';
import { ChangeDetectionStrategy, Component } from '@angular/core';

/** PLACEHOLDER — replaced by the owning feature team. */
@Component({ selector: 'fy-clients-placeholder', changeDetection: ChangeDetectionStrategy.OnPush, template: `<div class="page"><h1>clients</h1><p class="muted">Not built yet.</p></div>` })
class Placeholder {}

export const CLIENT_ROUTES: Routes = [{ path: '**', component: Placeholder }];
