import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";

export type FolderMode = "recycle" | "folder";
export class ChangedFileError extends Error {}
export const supportedImage = /\.(?:jpe?g|png|webp|avif|tiff?)$/i;
export const fileDigest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export function fileIdentity(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(":");
}

async function withFolderFile<T>(file: string, identity: string, read: (handle: fs.FileHandle) => Promise<T>): Promise<T> {
  const stat = await fs.lstat(file, { bigint: true });
  if (!stat.isFile() || fileIdentity(stat) !== identity) throw new ChangedFileError("File changed since the folder was selected.");
  const handle = await fs.open(file, "r");
  try {
    if (fileIdentity(await handle.stat({ bigint: true })) !== identity) throw new ChangedFileError("File changed before checking.");
    const result = await read(handle);
    if (fileIdentity(await handle.stat({ bigint: true })) !== identity) throw new ChangedFileError("File changed during checking.");
    return result;
  } finally { await handle.close(); }
}

export function readFolderFile(file: string, identity: string) {
  return withFolderFile(file, identity, handle => handle.readFile());
}

export function hashFolderFile(file: string, identity: string) {
  return withFolderFile(file, identity, async handle => {
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(256 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(chunk);
      if (!bytesRead) return hash.digest("hex");
      hash.update(chunk.subarray(0, bytesRead));
    }
  });
}

async function exists(file: string) {
  try { await fs.lstat(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

async function plainDirectory(dir: string) {
  const actual = await fs.realpath(dir);
  if (path.relative(actual, dir) !== "" || !(await fs.lstat(dir)).isDirectory()) throw new Error("Folder location changed.");
}

export async function checkRoot(root: string, identity: string) {
  await plainDirectory(root);
  const stat = await fs.stat(root, { bigint: true });
  if ([stat.dev, stat.ino].join(":") !== identity) throw new Error("The selected folder was replaced.");
}

// The private per-run directory keeps the original filename and gives interrupted moves
// a stable recovery location. An unrelated file at the source is never recycled.
export async function moveRejected(input: {
  root: string; rootIdentity: string; run: string; name: string; identity: string; digest: string; mode: FolderMode;
}, recycle: (file: string, digest: string) => Promise<void>) {
  const { root, name, run, digest, identity } = input;
  if (path.basename(name) !== name || !supportedImage.test(name) || !/^[a-f0-9-]{36}$/i.test(run)) throw new Error("Invalid image location.");
  await checkRoot(root, input.rootIdentity);
  const rejected = path.join(root, "_Rejected");
  const stage = path.join(rejected, run);
  for (const dir of [rejected, stage]) {
    await fs.mkdir(dir).catch(error => { if (error.code !== "EEXIST") throw error; });
    await plainDirectory(dir);
  }
  const original = path.join(root, name);
  const staged = path.join(stage, name);
  const matches = async (file: string) => fileDigest(await readFolderFile(file, identity)) === digest;
  if (!(await exists(staged))) {
    if (!(await matches(original))) throw new ChangedFileError("File changed since inspection.");
    await fs.rename(original, staged);
  }
  try {
    if (!(await matches(staged))) throw new ChangedFileError("File changed since inspection.");
    if (input.mode === "recycle") await recycle(staged, digest);
  } catch (error) {
    // File.Move fails when the destination exists, including a replacement
    // created after the check. It also works on volumes without hard links.
    if (await exists(staged) && !(await exists(original))) {
      try {
        if (process.platform !== "win32") throw new Error("Windows is required.");
        await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
          "$ErrorActionPreference='Stop'; [IO.File]::Move($env:GENESIS_STAGE_FILE,$env:GENESIS_SOURCE_FILE)"],
          { windowsHide: true, env: { ...process.env, GENESIS_STAGE_FILE: staged, GENESIS_SOURCE_FILE: original } });
      } catch { throw new Error("Check the original and _Rejected folders."); }
    }
    throw error;
  }
}
