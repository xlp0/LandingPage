import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { appendFileSync } from 'node:fs';
import { members, processes } from './process-group.mjs';

function unspecified(address) {
  const ip = address.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
  return ip === '::' || ip === '0.0.0.0';
}
function loopback(address) {
  const ip = address.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
  return ip === '::1' || /^127\.\d+\.\d+\.\d+$/.test(ip) || /^::ffff:127\.\d+\.\d+\.\d+$/.test(ip);
}
function addr(endpoint) {
  const match = endpoint.match(/^(\[[^\]]+\]|[^:]+):[^:]+$/);
  return match?.[1] ?? endpoint;
}
export function sockets(pids) {
  if (!pids.length) throw new Error('no application processes observed');
  if (process.platform === 'win32') {
    const ids = pids.map(Number).join(',');
    const script =
      '$ErrorActionPreference="Stop";$p=@(' +
      ids +
      ');$t=@(Get-NetTCPConnection | Where-Object {$_.OwningProcess -in $p} | Select-Object OwningProcess,LocalAddress,RemoteAddress,State);$u=@(Get-NetUDPEndpoint | Where-Object {$_.OwningProcess -in $p} | Select-Object OwningProcess,LocalAddress,LocalPort);ConvertTo-Json -Compress -InputObject @($t+$u)';
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr);
    return JSON.parse(result.stdout).filter((row) => {
      if (
        (row.State === 100 || row.State === 'Bound') &&
        unspecified(row.LocalAddress) &&
        (!row.RemoteAddress || unspecified(row.RemoteAddress))
      ) {
        return false;
      }
      return (
        !loopback(row.LocalAddress) ||
        (row.RemoteAddress && row.State !== 2 && row.State !== 'Listen' && !loopback(row.RemoteAddress))
      );
    });
  }
  const result = spawnSync('lsof', ['-w', '-nP', '-a', '-i', '-p', pids.join(','), '-Fpn'], { encoding: 'utf8' });
  if (result.error || ![0, 1].includes(result.status) || (result.status === 1 && result.stderr.trim()))
    throw result.error ?? new Error(result.stderr || 'lsof failed');
  let pid;
  const external = [];
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    if (
      line.startsWith('n') &&
      line
        .slice(1)
        .split('->')
        .some((e) => !loopback(addr(e)))
    )
      external.push({ pid, endpoint: line.slice(1) });
  }
  return external;
}
export function startCensus(binary, log) {
  let observed = 0,
    samples = 0,
    failure;
  const expected = basename(binary).toLowerCase();
  const sample = () => {
    const rows = processes();
    const roots = members(process.pid, rows).filter(
      (p) => basename(p.executable ?? '').toLowerCase() === expected,
    );
    if (!roots.length) return;
    observed += 1;
    const pids = [...new Set(roots.flatMap((p) => members(p.pid, rows).map((child) => child.pid)))];
    const external = sockets(pids);
    samples++;
    appendFileSync(
      log,
      JSON.stringify({ time: new Date().toISOString(), pids, non_loopback: external }) + '\n',
    );
    if (external.length) throw new Error('observed non-loopback app socket: ' + JSON.stringify(external));
  };
  const tick = () => {
    try {
      sample();
    } catch (e) {
      failure ??= e;
    }
  };
  let active = true;
  let timer;
  const schedule = () => {
    if (!active) return;
    timer = setTimeout(() => {
      tick();
      schedule();
    }, 500);
  };
  schedule();
  return {
    stop() {
      active = false;
      clearTimeout(timer);
    },
    sample() {
      tick();
      if (failure) throw failure;
    },
    finish() {
      active = false;
      clearTimeout(timer);
      tick();
      if (failure) throw failure;
      if (!observed) throw new Error('socket census never observed the packaged app');
      return { samples, non_loopback: 0 };
    },
  };
}
