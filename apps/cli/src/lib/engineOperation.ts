import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getEngine } from "./getEngine.ts";
import { readBytes, writeBytes } from "./io.ts";

/** Node-capable engine methods that have a corresponding CLI command. */
export const ENGINE_OPERATIONS = {
  merge: "mergePdfs",
  split: "splitPdf",
  rotate: "rotatePdf",
  organize: "organizePdf",
  crop: "cropPdf",
  protect: "protectPdf",
  unlock: "unlockPdf",
  watermark: "watermarkPdf",
  sign: "signPdf",
  halve: "halvePdf",
  "n-up": "nUpPdf",
  "fill-form": "fillPdfForm",
  "page-numbers": "addPageNumbers",
  "header-footer": "addHeaderFooter",
  "native-text-edit": "applyNativeTextEdits",
  "jpg-to-pdf": "jpgToPdf",
  redact: "redactPdf",
  "pdf-to-word": "pdfToWord",
  "pdf-to-excel": "pdfToExcel",
  "pdf-to-ppt": "pdfToPpt",
  "pdf-to-epub": "pdfToEpub",
  repair: "repairPdf",
  "repair-batch": "repairPdfBatch",
  "extract-images": "extractImages",
  "extract-text-runs": "extractPdfTextRuns",
  "apply-edits": "applyEdits",
} as const;

export type EngineOperation = keyof typeof ENGINE_OPERATIONS;

export type OperationRequest = {
  /** Method arguments in order. Use {"file": "path"} for Uint8Array inputs. */
  args: unknown[];
  /** Where to save results. CLI single-file results can also go to stdout. */
  output?: string;
};

type ArgumentRecord = Record<string, unknown>;

function isRecord(value: unknown): value is ArgumentRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolveBytes(value: unknown): unknown {
  if (!isRecord(value)) return value;
  if (typeof value.file === "string") return readBytes(value.file);
  if (typeof value.base64 === "string") return Uint8Array.from(Buffer.from(value.base64, "base64"));
  return value;
}

function mapArray(value: unknown, resolve: (item: unknown) => unknown): unknown {
  return Array.isArray(value) ? value.map(resolve) : value;
}

function resolveField(
  value: unknown,
  key: string,
  resolve: (field: unknown) => unknown = resolveBytes,
): unknown {
  return isRecord(value) && Object.hasOwn(value, key)
    ? { ...value, [key]: resolve(value[key]) }
    : value;
}

function resolveArguments(operation: EngineOperation, args: unknown[]): unknown[] {
  return args.map((value, index) => {
    if (index === 0) {
      switch (operation) {
        case "merge":
          return mapArray(value, resolveBytes);
        case "jpg-to-pdf":
        case "repair-batch":
          return mapArray(value, (item) => resolveField(item, "bytes"));
        default:
          return resolveBytes(value);
      }
    }
    if (index !== 1) return value;
    switch (operation) {
      case "sign":
        return resolveBytes(value);
      case "watermark":
        return resolveField(value, "image", (image) => resolveField(image, "bytes"));
      case "apply-edits":
        return mapArray(value, (item) => resolveField(item, "image", (image) => resolveField(image, "bytes")));
      case "pdf-to-epub":
        return resolveField(value, "coverImage");
      default:
        return value;
    }
  });
}

export async function executeEngineOperation(
  operation: EngineOperation,
  request: OperationRequest,
): Promise<unknown> {
  const engine = await getEngine();
  const method = ENGINE_OPERATIONS[operation];
  const fn = (engine as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[method];
  if (typeof fn !== "function") throw new Error(`Engine method unavailable: ${method}`);
  return fn.apply(engine, resolveArguments(operation, request.args));
}

export async function saveOperationResult(
  result: unknown,
  output?: string,
  writeStdout?: (bytes: Uint8Array) => Promise<void>,
): Promise<string> {
  if (!output && writeStdout) {
    const record = isRecord(result) ? result : undefined;
    const bytes = result instanceof Blob ? result : record?.bytes ?? record?.blob ?? result;
    if (bytes instanceof Uint8Array || bytes instanceof Blob) {
      await writeStdout(bytes instanceof Blob ? new Uint8Array(await bytes.arrayBuffer()) : bytes);
      return "";
    }
  }
  if (result instanceof Uint8Array) {
    if (!output) throw new Error("This operation returns a file; set output in the request.");
    writeBytes(output, result);
    return output;
  }
  if (result instanceof Blob) {
    if (!output) throw new Error("This operation returns a file; set output in the request.");
    writeBytes(output, new Uint8Array(await result.arrayBuffer()));
    return output;
  }
  if (result && typeof result === "object" && (result as { bytes?: unknown }).bytes instanceof Uint8Array) {
    if (!output) throw new Error("This operation returns a file; set output in the request.");
    const value = result as { bytes: Uint8Array; report?: unknown };
    writeBytes(output, value.bytes);
    return JSON.stringify({ output, report: value.report }, null, 2);
  }
  if (Array.isArray(result) && result.every((item) => item && typeof item === "object" && (item as { blob?: unknown }).blob instanceof Blob)) {
    if (!output) throw new Error("This operation returns files; set output to a directory in the request.");
    fs.mkdirSync(output, { recursive: true });
    for (const item of result as Array<{ blob: Blob; name: string; page: number }>) {
      const safeName = path.basename(item.name || `page-${item.page}.bin`);
      writeBytes(path.join(output, safeName), new Uint8Array(await item.blob.arrayBuffer()));
    }
    return `${result.length} image(s) written to ${output}`;
  }
  if (result && typeof result === "object" && (result as { blob?: unknown }).blob instanceof Blob) {
    if (!output) throw new Error("This operation returns a file; set output in the request.");
    const value = result as { blob: Blob; analysis?: unknown };
    writeBytes(output, new Uint8Array(await value.blob.arrayBuffer()));
    return JSON.stringify({ output, analysis: value.analysis }, null, 2);
  }
  if (Array.isArray(result) && result.every((item) => item instanceof Uint8Array)) {
    if (!output) throw new Error("This operation returns files; set output in the request.");
    const ext = path.extname(output);
    const stem = ext ? output.slice(0, -ext.length) : output;
    result.forEach((bytes, index) => writeBytes(`${stem}-${index + 1}${ext || ".pdf"}`, bytes));
    return `${result.length} files written from ${output}`;
  }
  if (result && typeof result === "object" && Array.isArray((result as { items?: unknown }).items)) {
    const { items } = result as { items: RepairBatchItem[] };
    if (output) {
      writeRepairBatch(output, items);
    }
  }
  return JSON.stringify(result, (_key, value) => value instanceof Uint8Array ? { byteLength: value.byteLength } : value, 2);
}


type RepairBatchItem = {
  fileName: string;
  ok: boolean;
  result?: { bytes: Uint8Array };
};

function isSameFileIdentity(current: fs.BigIntStats, identity: fs.BigIntStats): boolean {
  return current.dev === identity.dev
    && current.ino === identity.ino
    && current.birthtimeNs === identity.birthtimeNs;
}

function verifyOpenedDestinationIdentity(destination: string, fd: number): fs.BigIntStats | undefined {
  let wroteProbe = false;
  try {
    const before = fs.lstatSync(destination, { bigint: true, throwIfNoEntry: false });
    if (!before || !before.isFile() || before.size !== 0n) return undefined;

    const probe = crypto.randomBytes(32);
    const written = fs.writeSync(fd, probe, 0, probe.length, 0);
    wroteProbe = written > 0;
    if (written !== probe.length) return undefined;

    const after = fs.lstatSync(destination, { bigint: true, throwIfNoEntry: false });
    if (!after || !after.isFile() || !isSameFileIdentity(after, before) || after.size !== BigInt(probe.length)) {
      return undefined;
    }

    const noFollow = fs.constants.O_NOFOLLOW ?? 0;
    const verifyFd = fs.openSync(destination, fs.constants.O_RDONLY | noFollow);
    try {
      const observed = Buffer.allocUnsafe(probe.length + 1);
      const bytesRead = fs.readSync(verifyFd, observed, 0, observed.length, 0);
      if (bytesRead !== probe.length || !observed.subarray(0, probe.length).equals(probe)) {
        return undefined;
      }
    } finally {
      fs.closeSync(verifyFd);
    }

    const confirmed = fs.lstatSync(destination, { bigint: true, throwIfNoEntry: false });
    if (!confirmed || !confirmed.isFile() || !isSameFileIdentity(confirmed, after)) {
      return undefined;
    }
    return confirmed;
  } catch {
    return undefined;
  } finally {
    if (wroteProbe) {
      try {
        fs.ftruncateSync(fd, 0);
      } catch {
        // Best-effort cleanup of probe bytes on the open descriptor.
      }
    }
  }
}

function writeRepairBatch(output: string, items: RepairBatchItem[]): void {
  const destinations = new Set<string>();
  const files = items.flatMap(({ fileName, ok, result }) => {
    if (!ok || !result?.bytes) return [];
    // Require a portable basename, including on Windows.
    if (typeof fileName !== "string" || !fileName || fileName === "." || fileName === ".."
        || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(fileName)
        || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(fileName)) {
      throw new Error(`Unsafe batch repair output name: ${JSON.stringify(fileName)}`);
    }
    const destination = path.join(output, fileName);
    const key = fileName.normalize("NFC").toLowerCase();
    if (destinations.has(key)) {
      throw new Error(`Duplicate batch repair output: ${destination}`);
    }
    destinations.add(key);
    return [{ destination, bytes: result.bytes }];
  });

  for (const { destination } of files) {
    if (fs.lstatSync(destination, { throwIfNoEntry: false })) {
      throw new Error(`Batch repair output already exists: ${destination}`);
    }
  }

  fs.mkdirSync(output, { recursive: true });
  const created: Array<{ destination: string; identity: fs.BigIntStats }> = [];
  try {
    for (const { destination, bytes } of files) {
      const fd = fs.openSync(destination, "wx");
      try {
        let identity: fs.BigIntStats;
        try {
          identity = fs.fstatSync(fd, { bigint: true });
        } catch (error) {
          const fallbackIdentity = verifyOpenedDestinationIdentity(destination, fd);
          if (fallbackIdentity) {
            created.push({ destination, identity: fallbackIdentity });
          }
          throw error;
        }
        created.push({ destination, identity });
        fs.writeFileSync(fd, bytes);
      } catch (error) {
        try {
          fs.closeSync(fd);
        } catch {
          // Preserve the write error if closing also fails.
        }
        throw error;
      }
      fs.closeSync(fd);
    }
  } catch (error) {
    for (const { destination, identity } of created.reverse()) {
      try {
        const current = fs.lstatSync(destination, { bigint: true, throwIfNoEntry: false });
        if (current && current.isFile() && isSameFileIdentity(current, identity)) {
          fs.unlinkSync(destination);
        }
      } catch {
        // Continue rolling back other files and preserve the original failure.
      }
    }
    throw error;
  }
}
