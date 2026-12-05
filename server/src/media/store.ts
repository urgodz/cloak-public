import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Файловое хранилище зашифрованных медиа-блобов.
 *
 * Сервер хранит ТОЛЬКО шифртекст: клиент шифрует файл своим ключом до загрузки,
 * ключ передаётся получателю внутри E2E-сообщения. Здесь — просто байты на диск,
 * без какого-либо разбора содержимого.
 */
export class FileMediaStore {
  private readonly base: string;

  constructor(baseDir: string) {
    this.base = resolve(baseDir);
  }

  /** Сохранить блоб, вернуть его id (32 hex). */
  async put(bytes: Buffer): Promise<string> {
    await mkdir(this.base, { recursive: true });
    const id = randomUUID().replace(/-/g, "");
    const tmp = join(this.base, `${id}.tmp`);
    await writeFile(tmp, bytes);
    await rename(tmp, join(this.base, id)); // атомарно
    return id;
  }

  /** Прочитать блоб по id; undefined — если нет или id некорректен. */
  async get(id: string): Promise<Buffer | undefined> {
    if (!this.isValidId(id)) return undefined;
    try {
      return await readFile(join(this.base, id));
    } catch {
      return undefined;
    }
  }

  async remove(id: string): Promise<void> {
    if (!this.isValidId(id)) return;
    try {
      await unlink(join(this.base, id));
    } catch {
      /* нет файла — ок */
    }
  }

  /** id — строго 32 hex-символа: защита от path traversal (../, абс. пути). */
  isValidId(id: string): boolean {
    return /^[a-f0-9]{32}$/.test(id);
  }
}
