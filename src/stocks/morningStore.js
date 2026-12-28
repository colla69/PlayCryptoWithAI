/**
 * Where stocks research data lives on disk, and how a morning is read and written.
 *
 * Deliberately NOT under the crypto side's data folder: the live crypto container bind-mounts
 * that one from this checkout, so a file written there from a dev shell lands in the running
 * bot's state. Stocks data has its own folder (STOCKS_DATA_DIR, default <repo>/stocks-data,
 * git-ignored).
 *
 * A test process never resolves the default: tests pass their own temp dir.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { isTestProcess } from '../utils/runtimePaths.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function stocksDataDir() {
  if (process.env.STOCKS_DATA_DIR) return process.env.STOCKS_DATA_DIR;
  if (isTestProcess()) {
    throw new Error('stocksDataDir() in a test process: pass a temp dir or set STOCKS_DATA_DIR');
  }
  return path.join(REPO_ROOT, 'stocks-data');
}

/** Alpaca bar object -> the compact layout gapScan.js reads: [openTimeSec, o, h, l, c, v]. */
export function compactBar(bar) {
  return [Date.parse(bar.t) / 1000, bar.o, bar.h, bar.l, bar.c, bar.v];
}

export const morningPath = (dir, date) => path.join(dir, 'mornings', `${date}.json.gz`);

export function writeAtomic(file, buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, file);
}

export function writeMorning(dir, morning) {
  const file = morningPath(dir, morning.date);
  writeAtomic(file, zlib.gzipSync(JSON.stringify(morning)));
  return file;
}

export function readMorning(dir, date) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(morningPath(dir, date))).toString('utf8'));
}

export function hasMorning(dir, date) {
  return fs.existsSync(morningPath(dir, date));
}

/** Stored dates, ascending. */
export function listMornings(dir) {
  const folder = path.join(dir, 'mornings');
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.json\.gz$/.test(name))
    .map((name) => name.slice(0, 10))
    .sort();
}

export function writeJson(dir, relPath, value) {
  const file = path.join(dir, relPath);
  writeAtomic(file, Buffer.from(JSON.stringify(value)));
  return file;
}

export function readJson(dir, relPath) {
  return JSON.parse(fs.readFileSync(path.join(dir, relPath), 'utf8'));
}
