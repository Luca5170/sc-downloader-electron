// 01.11.26

// Folder of the videos chosen in the settings, and the folders of the library (film, series, anime)
// where a finished download is moved with the names the media servers want

const fs = require('fs');
const os = require('os');
const path = require('path');
const paths = require('../paths');
const storage = require('./storage');
const { AppError } = require('./errors');

const CONFIG_FILE = 'videos.json';
const LIBRARY_KEYS = ['film_path', 'tv_path', 'anime_path'];
const LIBRARY_NAMES = { film_path: 'dei film', tv_path: 'delle serie TV', anime_path: 'degli anime' };


function loadConfig() {
  const saved = storage.readJson(CONFIG_FILE, {});
  return storage.isObject(saved) ? saved : {};
}

/** Folder written in the settings, empty when it is the default one */
function loadPath() {
  const saved = loadConfig();
  return typeof saved.path === 'string' ? saved.path : '';
}

/** Folders of the library, an empty one leaves that kind of video in the folder of the downloads */
function loadLibrary() {
  const saved = loadConfig();
  return Object.fromEntries(LIBRARY_KEYS.map((key) => [key, typeof saved[key] === 'string' ? saved[key] : '']));
}

/** At the start of the program the saved folder becomes the one of the videos */
function load() {
  paths.setVideos(loadPath());
}

function expand(text) {
  return text.replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole).replace(/^~(?=$|[\\/])/, os.homedir());
}

/** A folder written by the user, checked: it must be complete and writable. Empty stays empty */
function checkFolder(value, what = '') {
  // The copy of a path from the explorer has the quotes
  let folder = expand(String(value ?? '').trim().replace(/^"|"$/g, '').trim());
  if (!folder) return '';

  // The folder the program is started from changes with its shortcut, a relative path would end up anywhere
  if (!path.isAbsolute(folder)) {
    throw new AppError(`Scrivi il percorso completo${what ? ` della cartella ${what}` : ''}, per esempio ${process.platform === 'win32' ? 'E:\\Film' : '/home/Film'}`);
  }

  folder = path.resolve(folder);

  try {
    fs.mkdirSync(folder, { recursive: true });
    const testFile = path.join(folder, `.sc-downloader-${process.pid}.tmp`);
    fs.writeFileSync(testFile, '');
    fs.unlinkSync(testFile);
  } catch (error) {
    if (!what) throw error;
    throw new AppError(`Non riesco a scrivere nella cartella ${what} (${folder}): ${error.code || error.message}`);
  }

  return folder;
}

/** Save the folders after checking them. Only the fields sent are changed */
function save(values = {}) {
  const config = { path: loadPath(), ...loadLibrary() };

  if ('path' in values) config.path = checkFolder(values.path);
  for (const key of LIBRARY_KEYS) {
    if (key in values) config[key] = checkFolder(values[key], LIBRARY_NAMES[key]);
  }

  storage.writeJson(CONFIG_FILE, config, 4);
  paths.setVideos(config.path);
  return config;
}

/** Save the folder of the downloads, an empty one goes back to the default */
function savePath(value) {
  return save({ path: value }).path;
}

module.exports = { LIBRARY_KEYS, loadPath, loadLibrary, load, save, savePath };
