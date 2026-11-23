import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { DayPeriod } from '../../core/domain/salutation';

/** Decorative sky behind the greeting: sunrise, sun and cloud, sunset, moon and stars. */
@Component({
  selector: 'fy-sky-scene',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `
  <svg viewBox="0 0 340 172" preserveAspectRatio="xMaxYMid slice" focusable="false">
    @switch (period()) {
      @case ('morning') {
        <g class="rise">
          <circle class="halo" cx="262" cy="124" r="74" /><circle class="halo in" cx="262" cy="124" r="52" />
          <circle class="sun" cx="262" cy="124" r="32" />
          <g class="rays"><path d="M262 74v-14M227 89l-10-10M297 89l10-10M212 124h-14M312 124h14" /></g>
        </g>
        <path class="hill far" d="M70 172c50-30 110-58 162-36 42 18 74 14 108-8v44z" />
        <path class="hill near" d="M110 172c44-26 100-28 140-18 34 8 60 8 90-6v24z" />
      }
      @case ('afternoon') {
        <circle class="halo" cx="268" cy="66" r="62" /><circle class="halo in" cx="268" cy="66" r="45" />
        <g class="rays spin"><path d="M268 18v-12M268 126v-12M220 66h-12M328 66h-12M234 32l-8-8M310 108l-8-8M234 100l-8 8M310 24l-8 8" /></g>
        <circle class="sun" cx="268" cy="66" r="29" />
        <g class="drift"><path class="cloud" d="M196 118a17 17 0 0 1 17-17 24 24 0 0 1 45-5 20 20 0 0 1 31 17 13 13 0 0 1-4 25h-73a16 16 0 0 1-16-20z" /></g>
      }
      @case ('evening') {
        <circle class="halo" cx="256" cy="112" r="78" /><circle class="halo in" cx="256" cy="112" r="56" />
        <g class="set"><circle class="sun" cx="256" cy="112" r="35" /></g>
        <path class="haze" d="M186 106h44M282 100h44M206 92h24" />
        <path class="hill far" d="M60 172c60-40 118-48 178-36 40 8 70 8 102-6v42z" />
        <path class="hill near" d="M100 172c50-26 106-30 152-18 38 8 60 4 88-6v24z" />
      }
      @case ('night') {
        <circle class="halo" cx="266" cy="64" r="58" /><circle class="halo in" cx="266" cy="64" r="42" />
        <path class="moon" d="M291 78a30 30 0 1 1-34-41 24 24 0 0 0 34 41z" />
        <g class="stars">
          <path d="M190 40l2.600 6.400 6.400 2.600-6.400 2.600-2.600 6.400-2.600-6.400-6.400-2.600 6.400-2.600z" />
          <path class="b" d="M316 108l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" />
          <path class="c" d="M222 104l1.800 4.200 4.200 1.800-4.200 1.800-1.800 4.200-1.800-4.200-4.200-1.800 4.200-1.800z" />
          <circle class="b" cx="168" cy="92" r="1.800" /><circle cx="208" cy="22" r="1.600" /><circle class="c" cx="320" cy="26" r="1.800" /><circle cx="258" cy="140" r="1.600" /><circle class="b" cx="146" cy="32" r="1.400" />
        </g>
      }
    }
  </svg>`,
  styles: [`
    :host { display: block; }
    svg { width: 100%; height: 100%; display: block; -webkit-mask-image: linear-gradient(90deg, transparent, #000 45%); mask-image: linear-gradient(90deg, transparent, #000 45%); }
    .sun { fill: #FFC475; }
    .halo { fill: #FFC475; opacity: 0.16; } .halo.in { opacity: 0.24; }
    .rays path { fill: none; stroke: #FFC475; stroke-width: 4; stroke-linecap: round; opacity: 0.85; }
    .hill.far { fill: #FF755F; opacity: 0.16; } .hill.near { fill: #FF755F; opacity: 0.22; }
    .cloud { fill: var(--fyr-surface); opacity: 0.92; stroke: var(--fyr-border); stroke-width: 1.5; }
    .set .sun { fill: #FF755F; }
    .set ~ .hill.far { fill: #9F342E; opacity: 0.16; } .set ~ .hill.near { fill: #322337; opacity: 0.2; }
    .haze { fill: none; stroke: #FFC475; stroke-width: 4; stroke-linecap: round; opacity: 0.6; }
    .moon { fill: #7686CF; }
    .stars { --star: #6C7CC4; }
    :host-context([data-theme='dark']) .moon { fill: #D3DBFF; }
    .stars { fill: var(--star); }
    :host-context([data-period='night']) .halo { fill: #8E9BDD; }
    :host-context([data-theme='dark']) .stars { --star: #FFE2B3; }
    @media (prefers-color-scheme: dark) { :host-context([data-theme='system']) .stars { --star: #FFE2B3; } :host-context([data-theme='system']) .moon { fill: #D3DBFF; } }
    /* Phones: the art sits in the corner, clear of the text, and fades out below. */
    @media (max-width: 600px) { .hill { display: none; } svg { -webkit-mask-image: linear-gradient(#000 62%, transparent); mask-image: linear-gradient(#000 62%, transparent); } }
    @media (prefers-reduced-motion: no-preference) {
      .rise { animation: rise 1.2s ease-out both; }
      .set { animation: set 1.2s ease-out both; }
      .drift { animation: drift 14s ease-in-out infinite alternate; }
      .spin { animation: spin 90s linear infinite; transform-origin: 268px 66px; }
      .stars > * { animation: twinkle 4s ease-in-out infinite; } .stars .b { animation-delay: 1.2s; } .stars .c { animation-delay: 2.4s; }
    }
    @keyframes rise { from { transform: translateY(26px); opacity: 0.3; } }
    @keyframes set { from { transform: translateY(-22px); } }
    @keyframes drift { to { transform: translateX(-14px); } }
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes twinkle { 50% { opacity: 0.35; } }
  `],
})
export class SkySceneComponent {
  readonly period = input.required<DayPeriod>();
}
