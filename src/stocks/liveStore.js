/**
 * What the live recorder saw, on disk: one folder per New-York day under <stocks data>/live,
 * one file per source, one JSON record per line in the order it was read.
 *
 *   live/2026-12-29/movers.jsonl      while the day is being recorded
 *   live/2026-12-29/movers.jsonl.gz   once the day is over
 *
 * Lines are only ever appended, so a recorder that stops halfway loses nothing it had written.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const liveDayDir = (dir, day) => path.join(dir, 'live', day);

export function appendLive(dir, day, source, record) {
  const folder = liveDayDir(dir, day);
  fs.mkdirSync(folder, { recursive: true });
  fs.appendFileSync(path.join(folder, `${source}.jsonl`), `${JSON.stringify(record)}\n`);
}

/** Every record of one source on one day, in the order written; [] when nothing is stored. */
export function readLive(dir, day, source) {
  const file = path.join(liveDayDir(dir, day), `${source}.jsonl`);
  let text = '';
  if (fs.existsSync(`${file}.gz`)) text += zlib.gunzipSync(fs.readFileSync(`${file}.gz`)).toString('utf8');
  if (fs.existsSync(file)) text += fs.readFileSync(file, 'utf8');
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/** Recorded days, ascending. */
export function listLiveDays(dir) {
  const folder = path.join(dir, 'live');
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter((name) => DAY.test(name)).sort();
}

/**
 * Compresses the files of every day before `today`. A day that was already compressed and then
 * recorded again (a forced run) keeps both parts: readLive() reads the .gz first.
 * @returns {number} files compressed
 */
export function compressFinishedDays(dir, today) {
  let done = 0;
  for (const day of listLiveDays(dir)) {
    if (day >= today) continue;
    const folder = liveDayDir(dir, day);
    for (const name of fs.readdirSync(folder).filter((entry) => entry.endsWith('.jsonl'))) {
      const file = path.join(folder, name);
      const earlier = fs.existsSync(`${file}.gz`) ? zlib.gunzipSync(fs.readFileSync(`${file}.gz`)) : Buffer.alloc(0);
      const tmp = `${file}.gz.tmp-${process.pid}`;
      fs.writeFileSync(tmp, zlib.gzipSync(Buffer.concat([earlier, fs.readFileSync(file)])));
      fs.renameSync(tmp, `${file}.gz`);
      fs.rmSync(file);
      done += 1;
    }
  }
  return done;
}

const lockPath = (dir, day) => path.join(liveDayDir(dir, day), 'recorder.pid');

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists and belongs to someone else.
    return err.code === 'EPERM';
  }
}

/**
 * One recorder per day: the scheduler starts it several times a morning, and only the first
 * start may record. A lock left by a recorder that died is taken over.
 * @returns {boolean} false when another recorder is running
 */
export function takeLock(dir, day, pid = process.pid) {
  const file = lockPath(dir, day);
  if (fs.existsSync(file)) {
    const holder = Number(fs.readFileSync(file, 'utf8'));
    if (holder !== pid && Number.isInteger(holder) && holder > 0 && isRunning(holder)) return false;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(pid));
  return true;
}

export function releaseLock(dir, day, pid = process.pid) {
  const file = lockPath(dir, day);
  if (fs.existsSync(file) && Number(fs.readFileSync(file, 'utf8')) === pid) fs.rmSync(file);
}
