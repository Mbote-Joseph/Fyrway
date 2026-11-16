import { Routes } from '@angular/router';
import { ChangeDetectionStrategy, Component } from '@angular/core';

/** PLACEHOLDER — replaced by the owning feature team. */
@Component({ selector: 'fy-learning-placeholder', changeDetection: ChangeDetectionStrategy.OnPush, template: `<div class="page"><h1>learning</h1><p class="muted">Not built yet.</p></div>` })
class Placeholder {}

export const LEARNING_ROUTES: Routes = [{ path: '**', component: Placeholder }];
