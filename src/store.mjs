import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** Derived data is keyed by the entire source prefix, never by an inferred user identity. */
export class Store {
  constructor(directory) { this.directory = directory; }
  async read(kind, id) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) return undefined;
    try { return JSON.parse(await readFile(join(this.directory, kind, `${id}.json`), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  }
  async write(kind, id, value) {
    const directory = join(this.directory, kind);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const destination = join(directory, `${id}.json`);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, destination);
  }
}
