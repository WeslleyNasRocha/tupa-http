import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

export async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

/**
 * Atomically writes JSON to `filePath` by writing to a sibling temp file
 * `<filePath>.tmp.<pid>.<nonce>` and performing `fs.rename`.
 */
export async function atomicWriteJson(
  filePath: string,
  data: unknown,
  indent = 2,
): Promise<void> {
  const dir = path.dirname(filePath);
  await ensureDir(dir);
  const nonce = crypto.randomBytes(6).toString("hex");
  const tempPath = `${filePath}.tmp.${process.pid}.${nonce}`;
  const serialized = `${JSON.stringify(data, null, indent)}\n`;

  try {
    await fs.writeFile(tempPath, serialized, "utf8");
    await fs.rename(tempPath, filePath);
  } catch (err) {
    try {
      await fs.unlink(tempPath);
    } catch {
      // best-effort cleanup
    }
    throw err;
  }
}

export async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function removePathIfExists(targetPath: string): Promise<void> {
  try {
    await fs.rm(targetPath, { recursive: true, force: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw err;
    }
  }
}

export async function listJsonFiles(dirPath: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith(".json") && !e.name.includes(".tmp."))
      .map((e) => path.join(dirPath, e.name));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return [];
    }
    throw err;
  }
}
