import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { err, ok, type Result } from "../../result.js";

const CACHE_DIR_ENV_VAR = "SOFTURE_COMPAT_CACHE_DIR";
export const NO_DOWNLOAD_ENV_VAR = "SOFTURE_COMPAT_NO_DOWNLOAD";

/** True when SOFTURE_COMPAT_NO_DOWNLOAD is set to anything but empty, `0` or `false`. */
export function isDownloadTurnedOff(env: NodeJS.ProcessEnv): boolean {
  const value = env[NO_DOWNLOAD_ENV_VAR]?.trim().toLowerCase();
  return value !== undefined && value !== "" && value !== "0" && value !== "false";
}

export type OasdiffRelease = {
  version: string;
  /** Release asset URL with `{asset}` in place of the file name. */
  urlTemplate: string;
  /** SHA-256 of every supported archive, keyed by the asset suffix (`linux_amd64`). */
  sha256: Readonly<Record<string, string>>;
  /** SHA-256 of the binary inside every archive, so a cached binary can be verified offline. */
  binarySha256: Readonly<Record<string, string>>;
};

/**
 * The oasdiff release the CLI downloads. The archive checksums are copied from the release's
 * `checksums.txt` and the binary checksums are taken from those verified archives; both ship in
 * the package, so a tampered mirror, release or cache entry cannot pass.
 */
export const PINNED_OASDIFF: OasdiffRelease = {
  version: "1.46.0",
  urlTemplate: "https://github.com/oasdiff/oasdiff/releases/download/v1.46.0/{asset}",
  sha256: {
    darwin_all: "a3e21a4d715f4b53ab2cef7cc5c8ec3da5916eefb60c318bf34a829ec0ab05ec",
    linux_amd64: "f426537c8798109d096d2b72e63b02bfcc1de03f3b732c215032b872f76b39c9",
    linux_arm64: "10b4eaab5e1f43021a9963b9087710b0603c430cb14b24c5897568cffce275a9",
    windows_amd64: "972b2ebd524e16100839f1e476f4844df4fa2e3ed88ccbabc3e5406eb48a5474",
    windows_arm64: "0822efec1fb459aef147a976988e7b8c51d680c74af722416115b5ad229af6cd",
  },
  binarySha256: {
    darwin_all: "36b65ca8418a985b1515179e8ee7d4b18b81fb2e88eb627cfe94683c9aac4f9d",
    linux_amd64: "94c8b508a5eefec0295328fe5231b270876ef8de1a1fa3b35122a7e5589f26f7",
    linux_arm64: "a760a77df905a6feca1407526e2dd46199f6f3433b5c1a1debc93e68aea88062",
    windows_amd64: "d9a5217c243f6fabf8e25e4b5cf9cef51d631665764716281d8221eb315ebbe2",
    windows_arm64: "b6f648775e33618e2e0366541a32334c9fb454287356d9fe7a87b76c96da9bf6",
  },
};

const DOWNLOAD_TIMEOUT_MS = 300_000;
/** The largest archive is about 15 MB; anything far bigger is not an oasdiff release. */
const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;

export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

type ProvidedOasdiff = { path: string; source: "cache" | "download" };

type ProvideResult =
  | { status: "provided"; oasdiff: ProvidedOasdiff }
  | { status: "unsupported"; platform: string }
  | { status: "not-cached" };

/** Asset suffix of the release archive for a platform, or undefined when oasdiff ships none. */
export function getAssetSuffix(platform: NodeJS.Platform, arch: string): string | undefined {
  if (platform === "darwin" && (arch === "x64" || arch === "arm64")) return "darwin_all";
  const os = platform === "linux" ? "linux" : platform === "win32" ? "windows" : undefined;
  const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : undefined;
  return os && cpu ? `${os}_${cpu}` : undefined;
}

/** Root of the CLI's cache: SOFTURE_COMPAT_CACHE_DIR, else the platform's user cache directory. */
export function getCacheDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const configured = env[CACHE_DIR_ENV_VAR];
  if (configured) return configured;
  const home = env.HOME || env.USERPROFILE || homedir();
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "softure-compat");
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "softure-compat");
}

/**
 * Returns a cached oasdiff of the pinned release, downloading it first when the cache has no
 * binary that matches the embedded SHA-256. The archive is checked before anything is written
 * to the cache, and the binary appears there only through an atomic rename. With downloads off
 * only the verified cache is used, and `not-cached` reports that it had nothing usable.
 */
export async function provideOasdiff(options: {
  env: NodeJS.ProcessEnv;
  isDownloadAllowed?: boolean;
  platform?: NodeJS.Platform;
  arch?: string;
  release?: OasdiffRelease;
  fetch?: FetchLike;
  log?: (message: string) => void;
}): Promise<Result<ProvideResult>> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const release = options.release ?? PINNED_OASDIFF;
  const suffix = getAssetSuffix(platform, arch);
  const expectedSha = suffix === undefined ? undefined : release.sha256[suffix];
  const expectedBinarySha = suffix === undefined ? undefined : release.binarySha256[suffix];
  if (suffix === undefined || expectedSha === undefined || expectedBinarySha === undefined) {
    return ok({ status: "unsupported", platform: `${platform}/${arch}` });
  }
  const binaryName = platform === "win32" ? "oasdiff.exe" : "oasdiff";
  const targetDir = join(getCacheDir(options.env, platform), "oasdiff", release.version, suffix);
  const target = join(targetDir, binaryName);
  if ((await getFileSha256(target)) === expectedBinarySha) {
    return ok({ status: "provided", oasdiff: { path: target, source: "cache" } });
  }
  if (options.isDownloadAllowed === false) return ok({ status: "not-cached" });

  const asset = `oasdiff_${release.version}_${suffix}.tar.gz`;
  const url = release.urlTemplate.replace("{asset}", asset);
  options.log?.(`downloading oasdiff ${release.version} from ${url}`);
  const archive = await downloadBytes(url, options.fetch ?? fetch);
  if (!archive.ok) return archive;
  const actualSha = createHash("sha256").update(archive.value).digest("hex");
  if (actualSha !== expectedSha) {
    return err(
      `oasdiff archive ${asset} failed the checksum check (expected sha256 ${expectedSha}, got ${actualSha})`,
    );
  }
  const binary = extractTarGzFile(archive.value, binaryName);
  if (!binary.ok) return err(`oasdiff archive ${asset}: ${binary.error}`);
  const binarySha = createHash("sha256").update(binary.value).digest("hex");
  if (binarySha !== expectedBinarySha) {
    return err(
      `oasdiff binary in ${asset} failed the checksum check (expected sha256 ${expectedBinarySha}, got ${binarySha})`,
    );
  }

  const written = await writeAtomically(targetDir, target, binary.value);
  if (!written.ok) return written;
  return ok({ status: "provided", oasdiff: { path: target, source: "download" } });
}

async function downloadBytes(url: string, fetchFn: FetchLike): Promise<Result<Buffer>> {
  let response: Response;
  try {
    response = await fetchFn(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  } catch (error) {
    return err(`oasdiff download from ${url} failed (${describeError(error)})`);
  }
  if (!response.ok) return err(`oasdiff download from ${url} returned HTTP ${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_ARCHIVE_BYTES) return err(`oasdiff download from ${url} is larger than expected`);
  try {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_ARCHIVE_BYTES) return err(`oasdiff download from ${url} is larger than expected`);
    return ok(bytes);
  } catch (error) {
    return err(`oasdiff download from ${url} was interrupted (${describeError(error)})`);
  }
}

/** Reads one regular file from a gzipped tar archive, by its name in the archive root. */
export function extractTarGzFile(archive: Buffer, fileName: string): Result<Buffer> {
  let tar: Buffer;
  try {
    tar = gunzipSync(archive);
  } catch {
    return err("is not a gzip file");
  }
  const BLOCK = 512;
  let offset = 0;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const fullName = (prefix ? `${prefix}/${name}` : name).replace(/^\.\//, "");
    const size = Number.parseInt(readTarString(header, 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156] ?? 0);
    if (Number.isNaN(size)) return err("has a corrupt tar header");
    const dataStart = offset + BLOCK;
    if (dataStart + size > tar.length) return err("is truncated");
    if (fullName === fileName && (type === "0" || type === "\0")) {
      return ok(Buffer.from(tar.subarray(dataStart, dataStart + size)));
    }
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }
  return err(`has no ${fileName}`);
}

function readTarString(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? field.length : end).toString("utf8");
}

async function writeAtomically(dir: string, target: string, content: Buffer): Promise<Result<void>> {
  const temp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(temp, content, { mode: 0o755 });
    await chmod(temp, 0o755);
    await rename(temp, target);
    return ok(undefined);
  } catch (error) {
    await rm(temp, { force: true });
    return err(`cannot write oasdiff to the cache at ${dir} (${describeError(error)})`);
  }
}

/** SHA-256 of a file, or undefined when it cannot be read (a missing cache entry is expected). */
async function getFileSha256(path: string): Promise<string | undefined> {
  try {
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  } catch {
    return undefined;
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    const code = (error as NodeJS.ErrnoException).code ?? (cause as NodeJS.ErrnoException | undefined)?.code;
    return code ? `${error.message}: ${code}` : error.message;
  }
  return String(error);
}
