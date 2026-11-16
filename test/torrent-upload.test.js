// 16.11.26

// Upload of a finished torrent to the nas stopped by the user: the files stay on the pc, the half file goes away,
// the nas coming back does not start it again, 'Riprova' sends only the files not yet there.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');

const ROOT = path.join(__dirname, 'tmp', 'torrent-upload');
const paths = require('../src/paths');

fs.rmSync(ROOT, { recursive: true, force: true });
paths.init({ data: path.join(ROOT, 'data'), videos: path.join(ROOT, 'videos') });

const nas = require('../src/lib/nas');
const { DownloadCancelled } = require('../src/util/cancel');
const { TorrentManager } = require('../src/gui/torrents');

const CONFIG = { enabled: true, film_path: '/Film', tv_path: '/Serie TV', anime_path: '/Anime' };
// Big enough not to look like samples, the fake nas sends nothing
const SIZE = 1000 * 1024 * 1024;
const FILES = [
  { index: 0, name: 'Show S01E01.mkv', size: SIZE, priority: 1 },
  { index: 1, name: 'Show S01E02.mkv', size: SIZE, priority: 1 },
];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, timeout = 3000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error('timeout');
    await wait(10);
  }
}

function setup() {
  const sent = [];
  const cancelled = [];

  // A slow nas: 10 blocks for every file, a block every 20 ms
  nas.loadConfig = () => CONFIG;
  nas.isEnabled = () => true;
  nas.isReachable = async () => true;
  nas.upload = async (config, local, remotePath, password, progress) => {
    try {
      for (let block = 1; block <= 10; block++) {
        await wait(20);
        progress(block * SIZE / 10, SIZE);
      }
    } catch (error) {
      if (error instanceof DownloadCancelled) cancelled.push(remotePath);
      throw error;
    }
    sent.push(remotePath);
    return remotePath;
  };
  nas.makeProgress = (callback) => (done, total) => callback('upload', done, total);

  // No qbittorrent: the torrent and its files are given here
  TorrentManager.prototype.poller = async () => {};
  const manager = new TorrentManager();
  manager.getClient = () => ({
    torrents: async () => [{ hash: 'h1' }],
    files: async () => FILES,
    delete: async () => {},
  });
  manager.filePath = (torrent, file) => path.join(ROOT, file.name);
  manager.save = () => {};

  const item = { id: 1, title: 'Show', hash: 'h1', tag: 't', media: { type: 'tv', name: 'Show', year: '2026' }, phase: 'upload', uploads: [], auto_uploads: 0 };
  manager.items.push(item);
  return { manager, item, sent, cancelled };
}

test('caricamento dei torrent sul NAS fermato e ripreso', async () => {
  const { manager, item, sent, cancelled } = setup();
  manager.uploads.put(item.id);

  // Stopped in the middle of the second file
  await until(() => sent.length === 1 && manager.uploadState.get(1)?.done > SIZE * 1.3);
  manager.stopUpload(1);
  assert.strictEqual(item.phase, 'done');
  assert.strictEqual(item.warning, 'caricamento sul NAS fermato');

  await until(() => cancelled.length === 1 && !manager.uploadState.has(1));
  assert.deepStrictEqual(cancelled, ['/Serie TV/Show (2026)/Stagione 01/Show - S01E02.mkv']);
  assert.strictEqual(item.uploads.length, 1);
  assert.strictEqual(item.phase, 'done');
  assert.strictEqual(item.warning, 'caricamento sul NAS fermato');

  // The nas is there, but a stopped upload does not start by itself
  await manager.retryPendingUploads();
  assert.strictEqual(item.phase, 'done');

  // Only one upload at a time can be stopped, and only while it runs
  assert.throws(() => manager.stopUpload(1), /non si sta caricando/);

  // 'Riprova' sends only the second episode
  manager.retryUpload(1);
  await until(() => item.phase === 'done');
  assert.strictEqual(item.warning, null);
  assert.deepStrictEqual(sent, ['/Serie TV/Show (2026)/Stagione 01/Show - S01E01.mkv', '/Serie TV/Show (2026)/Stagione 01/Show - S01E02.mkv']);
  assert.strictEqual(item.upload_stopped, false);
});

test('fermato prima di partire: non viene caricato nulla', async () => {
  const { manager, item, sent } = setup();

  manager.stopUpload(1);
  manager.uploads.put(item.id);
  await wait(300);

  assert.deepStrictEqual(sent, []);
  assert.strictEqual(item.phase, 'done');
  assert.strictEqual(item.warning, 'caricamento sul NAS fermato');
});
