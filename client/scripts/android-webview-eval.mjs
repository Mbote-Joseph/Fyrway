#!/usr/bin/env node
// Evaluates a JS expression inside the Fyrway WebView of a DEBUG build on a connected device/emulator
// (Chrome DevTools protocol over adb). Used for adb-driven reminder tests. Release builds are not debuggable.
// usage: node scripts/android-webview-eval.mjs '<expression returning a promise or value>'
import { execFileSync } from 'node:child_process';

const adb = `${process.env.ANDROID_HOME ?? `${process.env.HOME}/Library/Android/sdk`}/platform-tools/adb`;
const pid = execFileSync(adb, ['shell', 'pidof', 'app.fyrway.mobile']).toString().trim();
if (!pid) throw new Error('app.fyrway.mobile is not running');
execFileSync(adb, ['forward', 'tcp:9229', `localabstract:webview_devtools_remote_${pid}`]);
const targets = await (await fetch('http://127.0.0.1:9229/json')).json();
const page = targets.find((t) => t.type === 'page');
if (!page) throw new Error('no debuggable WebView page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: process.argv[2], awaitPromise: true, returnByValue: true } }));
const msg = await new Promise((r) => (ws.onmessage = (m) => r(JSON.parse(m.data))));
ws.close();
const res = msg.result?.result;
if (msg.result?.exceptionDetails) {
  console.error(JSON.stringify(msg.result.exceptionDetails));
  process.exit(1);
}
console.log(JSON.stringify(res?.value ?? res));
