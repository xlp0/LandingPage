import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { startWdioSession, createTauriCapabilities, cleanupWdioSession } from '@wdio/tauri-service';
import { appEnvironment } from '../lib/environment.mjs';

export async function launch(binary, profile, output, pickPath) {
  const driverProvider = process.platform === 'darwin' ? 'embedded' : 'external';
  const capabilities = createTauriCapabilities(binary, {
    driverProvider,
    logLevel: 'error',
    startTimeout: 90000,
    autoInstallTauriDriver: false,
  });
  const logDir = join(output, 'webdriver');
  await mkdir(logDir, { recursive: true });
  // Embedded and external providers both inherit this isolated worker's process environment.
  for (const name of Object.keys(process.env)) if (name.startsWith('TKN_')) delete process.env[name];
  process.env.TKN_PROFILE_DIR = profile;
  if (pickPath) process.env.TKN_TEST_PICK_PATH = pickPath;
  const browser = await startWdioSession(capabilities, {
    driverProvider,
    logDir,
    logLevel: 'error',
    env: { ...appEnvironment(profile), ...(pickPath ? { TKN_TEST_PICK_PATH: pickPath } : {}) },
    autoInstallTauriDriver: false,
  });
  return { browser, close: () => cleanupWdioSession(browser) };
}

export async function selectWindow(browser, label) {
  await browser.waitUntil(
    async () => {
      for (const id of await browser.getWindowHandles()) {
        await browser.switchToWindow(id);
        if ((await browser.execute(() => window.__TAURI_INTERNALS__?.metadata.currentWindow.label)) === label)
          return true;
      }
      return false;
    },
    { timeout: 20000, timeoutMsg: 'missing ' + label + ' window' },
  );
}

export async function gateway(browser, method, params = {}) {
  const reply = await browser.executeAsync(
    (method, params, done) => {
      const id = crypto.randomUUID();
      window.__TAURI_INTERNALS__.invoke('plugin:clm|' + method.replaceAll('.', '_'), { id, params }).then(
        (frame) => done(frame.id === id ? { frame } : { failed: 'uncorrelated reply' }),
        (error) => done({ failed: String(error) }),
      );
    },
    method,
    params,
  );
  if (reply.failed) throw new Error(reply.failed);
  if (reply.frame.error) throw new Error(reply.frame.error.message);
  return reply.frame.result.value;
}
