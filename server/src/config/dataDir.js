import fs from 'node:fs';
import path from 'node:path';

/**
 * R1.3: with DATA_DIR set (a cloud volume), make it and its uploads folder exist and readable by this user only (0700)
 * before anything is written. Without DATA_DIR (a local install) nothing is changed. Never deletes or moves anything.
 * Returns what it did, for the startup log (paths only, no contents).
 */
export function preparePrivateDataDir({ dataPath, uploadPath, log = () => {} }) {
  if (!dataPath) return { prepared: false };
  for (const dir of [dataPath, uploadPath, path.join(uploadPath, 'resumes')]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
    } catch (err) {
      log({ code: err.code, dir }, 'Could not restrict data folder permissions');
    }
  }
  fs.accessSync(dataPath, fs.constants.R_OK | fs.constants.W_OK); // fail fast if the volume isn't writable
  return { prepared: true };
}
