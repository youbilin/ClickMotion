import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { defaultFfmpegBinary } from '../apps/motion-engine/src/render/media.mjs';

// Only the benchmark's descendants contribute to the sums. RSS includes shared
// pages once per process. Keep the peak of simultaneous sums, not a sum of peaks.
export function treeSample(rows, rootPid, samplerPid, ffmpegName) {
  const children = new Map();
  for (const row of rows) {
    if (!children.has(row.parent)) children.set(row.parent, []);
    children.get(row.parent).push(row);
  }
  const sample = { total: 0, node: 0, browser: 0, ffmpeg: 0 };
  const visited = new Set([samplerPid]);
  function visit(row, group) {
    if (!row || visited.has(row.pid)) return;
    visited.add(row.pid);
    sample[group] += row.bytes;
    sample.total += row.bytes;
    for (const child of children.get(row.pid) || []) {
      const name = path.basename(child.name).toLowerCase();
      const kind = name === ffmpegName || /^ffmpeg(\.exe)?$/.test(name) ? 'ffmpeg'
        : /chrome|chromium|headless.shell|msedge/.test(name) ? 'browser' : group;
      visit(child, kind);
    }
  }
  visit(rows.find((row) => row.pid === rootPid), 'node');
  return sample;
}

// Keep one sampler alive so PowerShell startup is outside the measured interval.
// A closed stdin ends the loop even if the benchmark process exits unexpectedly.
const WINDOWS = `
  $ErrorActionPreference = 'Stop'
  while ($null -ne [Console]::ReadLine()) {
    $rows = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,Name
    foreach ($r in $rows) {
      [Console]::WriteLine(('{0} {1} {2} {3}' -f $r.ProcessId,$r.ParentProcessId,$r.WorkingSetSize,$r.Name))
    }
    [Console]::WriteLine('END')
  }`;

export async function startSampler() {
  const windows = process.platform === 'win32';
  const sampler = windows
    ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS], { windowsHide: true })
    : spawn('sh', ['-c', 'while read -r line; do ps -ax -o pid=,ppid=,rss=,comm= || exit 1; echo END; done']);
  const ffmpegName = path.basename(defaultFfmpegBinary()).toLowerCase();
  const peaks = { total: 0, node: 0, browser: 0, ffmpeg: 0 };
  let samples = 0;
  let rows = [];
  let timer;
  let failure;
  let ready;
  const first = new Promise((resolve) => { ready = resolve; });
  const fail = (error) => { failure ??= error; ready(); };
  sampler.on('error', fail);
  sampler.stdin.on('error', fail);
  let stderr = '';
  sampler.stderr.on('data', (data) => { stderr = (stderr + data).slice(-500); });
  const closed = new Promise((resolve) => sampler.once('close', (code) => {
    if (code !== 0 || !sampler.stdin.writableEnded) fail(new Error('Memory sampler failed. ' + stderr));
    resolve();
  }));
  const lines = createInterface({ input: sampler.stdout });
  lines.on('line', (line) => {
    if (line !== 'END') {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
      if (match) rows.push({ pid: +match[1], parent: +match[2], bytes: +match[3] * (windows ? 1 : 1024), name: match[4] });
      return;
    }
    const sample = treeSample(rows, process.pid, sampler.pid, ffmpegName);
    rows = [];
    if (!sample.node) return fail(new Error('Memory sampler could not read the benchmark process.'));
    for (const key of Object.keys(peaks)) peaks[key] = Math.max(peaks[key], sample[key]);
    samples++;
    ready();
    if (!sampler.stdin.writableEnded) timer = setTimeout(() => sampler.stdin.write('\n'), 200);
  });
  sampler.stdin.write('\n');
  const startup = setTimeout(() => { fail(new Error('Memory sampler startup timed out.')); sampler.kill(); }, 15000);
  await first;
  clearTimeout(startup);
  if (failure) {
    sampler.kill();
    throw failure;
  }
  return async () => {
    clearTimeout(timer);
    sampler.stdin.end();
    await closed;
    if (failure) throw failure;
    return { samples, peakRssBytes: peaks };
  };
}
