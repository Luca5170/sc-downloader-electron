// 16.11.26

// Updates of the program from AiSlopHub, the same server of the updates of the android app.
// At the start and then every few hours the server is asked for a newer installer: the user chooses to install it now
// or later, the installer is downloaded, checked with its sha-256 and run in silent mode, then the program closes
// and the installer opens it again. Running downloads pause and go on at the next start, like when the program closes.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const SERVER = process.env.SC_UPDATE_SERVER || 'https://94.177.161.242:8443';
const PACKAGE = 'it.luca.scdownloader.windows';
const FIRST_CHECK = 10 * 1000;
const CHECK_EVERY = 6 * 3600 * 1000;
const FOCUS_PAUSE = 3600 * 1000;           // Coming back to the window asks again, at most once an hour
const LATER = 24 * 3600 * 1000;            // 'Più tardi' hides the same version for a day
const TIMEOUT = 15 * 1000;


// [ versions ]
/** 1.2.3 becomes 10203: the number of the server has to grow with every version */
function versionCode(version) {
  const [major = 0, minor = 0, patch = 0] = String(version).split(/[.-]/).map((part) => parseInt(part, 10) || 0);
  return major * 10000 + minor * 100 + patch;
}

/** The answer of the server, null when there is nothing to install */
function readAnswer(answer, current) {
  const latest = answer && answer.update_available ? answer.latest : null;
  if (!latest || !latest.download_url || !/^[0-9a-f]{64}$/i.test(latest.sha256 || '')) return null;
  if (latest.platform && latest.platform !== 'windows') return null;
  if (!(latest.version_code > current)) return null;
  return latest;
}

/** A version put off with 'Più tardi' is not proposed again for a day, a mandatory one always */
function shouldPropose(latest, state, now = Date.now(), manual = false) {
  if (manual || latest.mandatory) return true;
  return !(state.later_code === latest.version_code && now < (state.later_until || 0));
}

function formatSize(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(0)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}


// [ updater ]
class Updater {
  /**
   * electron: the module, getWindow: the window if open, isBusy: true while downloads run,
   * quit: closes the program after the installer started
   */
  constructor({ electron, getWindow, isBusy, quit }) {
    this.electron = electron;
    this.getWindow = getWindow;
    this.isBusy = isBusy;
    this.quit = quit;
    this.app = electron.app;
    this.stateFile = path.join(this.app.getPath('userData'), 'update.json');
    this.lastCheck = 0;
    this.working = false;
    this.timer = null;
  }

  get current() {
    return versionCode(this.app.getVersion());
  }

  // An unpacked program from the sources has no installer to replace, the variable allows tests
  get enabled() {
    return this.app.isPackaged || Boolean(process.env.SC_UPDATE_SERVER);
  }

  loadState() {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    } catch {
      return {};
    }
  }

  saveState(state) {
    try {
      fs.writeFileSync(this.stateFile, JSON.stringify(state, null, 2));
    } catch {
      // Without the file 'Più tardi' lasts until the program closes
    }
  }

  start() {
    if (!this.enabled) return;

    this.announceInstalled();

    // The first check waits for the page to load, the focus of the new window does not ask before it
    this.lastCheck = Date.now();
    setTimeout(() => this.check(), FIRST_CHECK);
    this.timer = setInterval(() => this.check(), CHECK_EVERY);
  }

  /** The window came back in front */
  onFocus() {
    if (this.enabled && Date.now() - this.lastCheck > FOCUS_PAUSE) this.check();
  }

  /** After an update the program says which version it is now */
  announceInstalled() {
    const state = this.loadState();
    if (!state.installing) return;

    const installed = state.installing === this.app.getVersion();
    delete state.installing;
    this.saveState(state);

    const { Notification } = this.electron;
    if (installed && Notification.isSupported()) {
      new Notification({ title: 'SC Downloader aggiornato', body: `Ora hai la versione ${this.app.getVersion()}.` }).show();
    }
  }

  async ask(url) {
    const response = await this.electron.net.fetch(url, { signal: AbortSignal.timeout(TIMEOUT), cache: 'no-store' });
    if (!response.ok) throw new Error(`il server degli aggiornamenti ha risposto ${response.status}`);
    return response.json();
  }

  /** manual: asked by the user, then also 'nessun aggiornamento' and the errors are shown */
  async check(manual = false) {
    if (this.working) return;
    this.working = true;
    this.lastCheck = Date.now();

    try {
      const answer = await this.ask(`${SERVER}/api/apps/${PACKAGE}/latest?current=${this.current}`);
      const latest = readAnswer(answer, this.current);

      if (!latest) {
        if (manual) await this.message('info', 'Nessun aggiornamento', `Hai già l'ultima versione (${this.app.getVersion()}).`);
        return;
      }

      const state = this.loadState();
      if (shouldPropose(latest, state, Date.now(), manual)) await this.propose(latest, state);
    } catch (error) {
      // Without network the check fails in silence and is tried again later
      console.error(`Update check failed: ${error.stack || error}`);
      if (manual) await this.message('error', 'Aggiornamenti non disponibili', `Il controllo non è riuscito: ${error.message}`);
    } finally {
      this.working = false;
    }
  }

  async propose(latest, state) {
    const detail = [
      `Hai la versione ${this.app.getVersion()}. Dimensione: ${formatSize(latest.size || 0)}.`,
      latest.changelog ? `\nNovità:\n${latest.changelog.trim()}` : '',
      this.isBusy() ? '\nI download in corso si fermano e riprendono da soli dopo l\'aggiornamento.' : '',
      latest.mandatory ? '\nQuesto aggiornamento è obbligatorio.' : '',
    ].filter(Boolean).join('\n');

    const buttons = latest.mandatory ? ['Aggiorna ora'] : ['Aggiorna ora', 'Più tardi'];
    const choice = await this.messageBox({
      type: 'info',
      title: 'Aggiornamento disponibile',
      message: `È disponibile SC Downloader ${latest.version_name}`,
      detail,
      buttons,
      defaultId: 0,
      cancelId: latest.mandatory ? 0 : 1,
      noLink: true,
    });

    if (choice !== 0) {
      this.saveState({ ...state, later_code: latest.version_code, later_until: Date.now() + LATER });
      return;
    }

    try {
      const installer = await this.download(latest);
      this.install(installer, latest);
    } catch (error) {
      this.progress(-1);
      await this.message('error', 'Aggiornamento non riuscito', `${error.message}\n\nPuoi riprovare più tardi o scaricarlo da ${SERVER}/app/${PACKAGE}`);
    }
  }

  /** The installer goes in the temporary folder, its sha-256 has to be the one of the server */
  async download(latest) {
    const target = path.join(this.app.getPath('temp'), `SC Downloader Setup ${latest.version_name.replace(/[^\w.-]/g, '_')}.exe`);
    const partial = `${target}.parte`;

    const response = await this.electron.net.fetch(latest.download_url, { headers: { 'X-AiSlopHub-Source': 'app' }, cache: 'no-store' });
    if (!response.ok) throw new Error(`Il download dell'aggiornamento ha risposto ${response.status}`);

    const total = latest.size || Number(response.headers.get('content-length')) || 0;
    const hash = crypto.createHash('sha256');
    const file = fs.createWriteStream(partial);
    let received = 0;

    try {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;

        hash.update(value);
        received += value.length;
        if (!file.write(value)) await new Promise((resolve) => file.once('drain', resolve));
        if (total) this.progress(received / total);
      }
    } finally {
      await new Promise((resolve) => file.end(resolve));
    }

    if (hash.digest('hex').toLowerCase() !== latest.sha256.toLowerCase()) {
      fs.rmSync(partial, { force: true });
      throw new Error('Il file scaricato non corrisponde a quello pubblicato (SHA-256 diverso).');
    }

    fs.rmSync(target, { force: true });
    fs.renameSync(partial, target);
    return target;
  }

  /** The installer of electron-builder in silent mode replaces the program and opens it again */
  install(installer, latest) {
    this.progress(2);   // Indeterminate bar while the program closes
    this.saveState({ ...this.loadState(), installing: latest.version_name });

    const child = spawn(installer, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' });
    child.unref();
    this.quit();
  }

  progress(value) {
    const window = this.getWindow();
    if (window && !window.isDestroyed()) window.setProgressBar(value);
  }

  async messageBox(options) {
    const window = this.getWindow();
    const { dialog } = this.electron;
    const result = window && !window.isDestroyed() ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    return result.response;
  }

  message(type, title, detail) {
    return this.messageBox({ type, title, message: title, detail, buttons: ['OK'], noLink: true });
  }
}

module.exports = { Updater, versionCode, readAnswer, shouldPropose, PACKAGE, SERVER };
