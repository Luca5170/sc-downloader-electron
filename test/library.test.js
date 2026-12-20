// 20.12.26

// Folders of the library: a finished download is moved there with the names of the media servers

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-library-'));
const paths = require('../src/paths');
paths.init({ data: path.join(root, 'data'), videos: path.join(root, 'downloads') });

const videos = require('../src/util/videos');
const nas = require('../src/lib/nas');

function makeVideo(name) {
  const file = paths.videos(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'video');
  return file;
}

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('without folders of the library the file stays in the downloads', async () => {
  const file = makeVideo('film.mp4');
  const result = await nas.finalize(file, { name: 'Elf', year: '2003', type: 'movie' });

  assert.strictEqual(result.path, paths.videos('Elf (2003).mp4'));
  assert.ok(fs.existsSync(result.path));
});

test('film, series and anime go in their folders with the names of the media servers', async () => {
  const library = { film_path: path.join(root, 'Film'), tv_path: path.join(root, 'Serie TV'), anime_path: path.join(root, 'Anime') };
  videos.save(library);

  const film = await nas.finalize(makeVideo('a.mp4'), { name: 'Elf', year: '2003', type: 'movie' });
  assert.strictEqual(film.path, path.join(library.film_path, 'Elf (2003)', 'Elf (2003).mp4'));

  const episode = await nas.finalize(makeVideo('dark/b.mp4'), { name: 'Dark', year: '2017', type: 'tv', season: 1, episode_number: 1, episode_name: 'Segreti' });
  assert.strictEqual(episode.path, path.join(library.tv_path, 'Dark (2017)', 'Stagione 01', 'Dark - S01E01 - Segreti.mp4'));

  const anime = await nas.finalize(makeVideo('anime/c.mp4'), { name: 'Fire Force', year: '2019', type: 'anime', episode_number: 3 });
  assert.strictEqual(anime.path, path.join(library.anime_path, 'Fire Force (2019)', 'Stagione 01', 'Fire Force - S01E03.mp4'));

  for (const result of [film, episode, anime]) {
    assert.ok(fs.existsSync(result.path));
    assert.strictEqual(result.warning, null);
  }
  assert.deepStrictEqual(fs.readdirSync(paths.videos()).filter((name) => name !== 'Elf (2003).mp4' && name !== 'anime'), []);
  assert.ok(!fs.existsSync(paths.videos('dark')), 'the empty folder of the series is removed');
});

test('a kind without folder stays in the downloads, the others move', async () => {
  videos.save({ film_path: path.join(root, 'Film'), tv_path: '', anime_path: '' });

  const result = await nas.finalize(makeVideo('anime/d.mp4'), { name: 'One Piece', year: '1999', type: 'anime', episode_number: 1 });
  assert.strictEqual(path.dirname(result.path), paths.videos('anime'));
});

test('a folder that cant be written leaves the file where it is, with a warning', async () => {
  const blocked = path.join(root, 'blocked');
  videos.save({ film_path: blocked });
  fs.rmSync(blocked, { recursive: true });
  fs.writeFileSync(blocked, 'not a folder');

  const result = await nas.finalize(makeVideo('e.mp4'), { name: 'Logan', year: '2017', type: 'movie' });
  assert.strictEqual(result.path, paths.videos('Logan (2017).mp4'));
  assert.ok(fs.existsSync(result.path));
  assert.match(result.warning, /Non riesco a spostare/);
});

test('relative folders are refused', () => {
  assert.throws(() => videos.save({ film_path: 'Film' }), /percorso completo della cartella dei film/);
});
