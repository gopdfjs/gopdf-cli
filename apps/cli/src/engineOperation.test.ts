import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runEngineOperation } from "./commands/engineOperation.ts";
import { ENGINE_OPERATIONS, executeEngineOperation, saveOperationResult } from "./lib/engineOperation.ts";

const { getEngine } = vi.hoisted(() => ({ getEngine: vi.fn() }));
vi.mock("./lib/getEngine.ts", () => ({ getEngine: () => getEngine() }));

const tempDirs: string[] = [];
afterEach(() => {
  vi.clearAllMocks();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("engine operation bridge", () => {
  it("maps every pending Node method to its CLI command", () => {
    expect(Object.keys(ENGINE_OPERATIONS)).toEqual([
      "merge", "split", "rotate", "organize", "crop", "protect", "unlock", "watermark",
      "sign", "halve", "n-up", "fill-form", "page-numbers", "header-footer", "native-text-edit",
      "jpg-to-pdf", "redact", "pdf-to-word", "pdf-to-excel", "pdf-to-ppt", "pdf-to-epub",
      "repair", "repair-batch", "extract-images", "extract-text-runs", "apply-edits",
    ]);
  });

  it("calls the selected engine method after resolving byte-file arguments", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-operation-"));
    tempDirs.push(dir);
    const input = path.join(dir, "input.pdf");
    fs.writeFileSync(input, Buffer.from([1, 2, 3]));
    const mergePdfs = vi.fn(async (inputs: Uint8Array[]) => inputs[0]);
    getEngine.mockResolvedValue({ mergePdfs });

    await expect(executeEngineOperation("merge", { args: [[{ file: input }]] })).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(mergePdfs).toHaveBeenCalledWith([new Uint8Array([1, 2, 3])]);
  });

  it("writes binary engine results to the requested path", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-operation-"));
    tempDirs.push(dir);
    const output = path.join(dir, "out.pdf");
    await saveOperationResult(new Uint8Array([4, 5]), output);
    expect(fs.readFileSync(output)).toEqual(Buffer.from([4, 5]));
  });

  it("writes repaired PDF bytes while preserving the repair report", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-operation-"));
    tempDirs.push(dir);
    const output = path.join(dir, "repaired.pdf");
    const summary = await saveOperationResult({ bytes: new Uint8Array([6]), report: { validated: true } }, output);
    expect(fs.readFileSync(output)).toEqual(Buffer.from([6]));
    expect(summary).toContain('"validated": true');
  });
});

describe("operation argument decoding", () => {
  const encoded = { base64: "AQID" };

  it("preserves literal form values and nested validation data", async () => {
    const fillPdfForm = vi.fn();
    getEngine.mockResolvedValue({ fillPdfForm });
    const values = { file: "Project Alpha", base64: "literal" };
    const fields = [{ name: "notes", kind: "text", value: { file: "literal", base64: "literal" } }];
    await executeEngineOperation("fill-form", { args: [encoded, values, { flatten: true }, fields] });
    expect(fillPdfForm).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), values, { flatten: true }, fields);
  });

  it("decodes nested image bytes while preserving sibling properties", async () => {
    const applyEdits = vi.fn();
    getEngine.mockResolvedValue({ applyEdits });
    const image = { bytes: encoded, mimeType: "image/png" };
    await executeEngineOperation("apply-edits", { args: [encoded, [{ image, text: "literal" }]] });
    const bytes = new Uint8Array([1, 2, 3]);
    expect(applyEdits).toHaveBeenCalledWith(bytes, [{ image: { ...image, bytes }, text: "literal" }]);
  });

  it.each([
    ["sign", "signPdf", [encoded], [new Uint8Array([1, 2, 3])]],
    ["watermark", "watermarkPdf", [{ image: { bytes: encoded } }], [{ image: { bytes: new Uint8Array([1, 2, 3]) } }]],
    ["pdf-to-epub", "pdfToEpub", [{ coverImage: encoded }], [{ coverImage: new Uint8Array([1, 2, 3]) }]],
  ] as const)("decodes %s secondary byte inputs", async (operation, method, args, decoded) => {
    const fn = vi.fn();
    getEngine.mockResolvedValue({ [method]: fn });
    await executeEngineOperation(operation, { args: [encoded, ...args] });
    expect(fn).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), ...decoded);
  });
});

describe("batch repair destinations", () => {
  function makeBatch(...names: string[]) {
    return {
      items: names.map((fileName, index) => ({
        fileName, ok: true, result: { bytes: Uint8Array.of(index + 1) },
      })),
      successCount: names.length,
    };
  }

  it.each(["first.pdf", "FIRST.pdf", "../escaped.pdf", "..\\escaped.pdf", "sub/file.pdf", "/escaped.pdf"])(
    "rejects duplicate or unsafe destination %s before writing",
    async (name) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
      tempDirs.push(dir);
      const output = path.join(dir, "output");
      await expect(saveOperationResult(makeBatch("first.pdf", name), output)).rejects.toThrow(/Duplicate|Unsafe/);
      expect(fs.readdirSync(dir)).toEqual([]);
    },
  );

  it("checks existing entries, including dangling symlinks, before writing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
    tempDirs.push(dir);
    const existing = path.join(dir, "existing.pdf");
    fs.symlinkSync(path.join(dir, "missing.pdf"), existing);
    await expect(saveOperationResult(makeBatch("first.pdf", "existing.pdf"), dir)).rejects.toThrow("already exists");
    expect(fs.readdirSync(dir)).toEqual(["existing.pdf"]);
    expect(fs.lstatSync(existing).isSymbolicLink()).toBe(true);
  });

  it("saves distinct files and retains the result summary", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
    tempDirs.push(dir);
    const summary = await saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir);
    expect(JSON.parse(summary).successCount).toBe(2);
    expect(fs.readFileSync(path.join(dir, "first.pdf"))).toEqual(Buffer.from([1]));
    expect(fs.readFileSync(path.join(dir, "second.pdf"))).toEqual(Buffer.from([2]));
  });

  it("rolls back completed and partial writes and allows a retry in the same directory", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
    tempDirs.push(dir);
    const first = path.join(dir, "first.pdf");
    const second = path.join(dir, "second.pdf");
    const writeFile = fs.writeFileSync;
    const failure = Object.assign(new Error("simulated disk full"), { code: "ENOSPC" });
    const write = vi.spyOn(fs, "writeFileSync").mockImplementationOnce(writeFile)
      .mockImplementationOnce((fd, bytes) => {
        expect(fs.readFileSync(first)).toEqual(Buffer.from([1]));
        writeFile(fd, bytes);
        expect(fs.existsSync(second)).toBe(true);
        throw failure;
      });
    try {
      await expect(saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir)).rejects.toBe(failure);
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      write.mockRestore();
    }

    await saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir);
    expect(fs.readFileSync(first)).toEqual(Buffer.from([1]));
    expect(fs.readFileSync(second)).toEqual(Buffer.from([2]));
  });

  it("preserves a replacement and an exclusive-create collision during rollback", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
    tempDirs.push(dir);
    const first = path.join(dir, "first.pdf");
    const second = path.join(dir, "second.pdf");
    const openFile = fs.openSync;
    const open = vi.spyOn(fs, "openSync").mockImplementationOnce(openFile)
      .mockImplementationOnce((destination, flags, mode) => {
        fs.renameSync(first, path.join(dir, "moved.pdf"));
        fs.writeFileSync(first, "replacement", { flag: "wx" });
        fs.writeFileSync(second, "competing", { flag: "wx" });
        return openFile(destination, flags, mode);
      });
    try {
      await expect(saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir)).rejects.toMatchObject({
        code: "EEXIST", path: second,
      });
    } finally {
      open.mockRestore();
    }
    expect(fs.readFileSync(first, "utf8")).toBe("replacement");
    expect(fs.readFileSync(second, "utf8")).toBe("competing");
  });

  it("rolls back the second file when fstatSync fails after exclusive creation and allows retry", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
    tempDirs.push(dir);
    const keep = path.join(dir, "keep.txt");
    const first = path.join(dir, "first.pdf");
    const second = path.join(dir, "second.pdf");
    fs.writeFileSync(keep, "unrelated");
    const realFstatSync = fs.fstatSync;
    const failure = Object.assign(new Error("simulated fstat failure"), { code: "EIO" });
    let callCount = 0;
    const fstat = vi.spyOn(fs, "fstatSync").mockImplementation(((fd, options) => {
      callCount += 1;
      if (callCount === 2) {
        expect(fs.existsSync(second)).toBe(true);
        throw failure;
      }
      return realFstatSync(fd, options);
    }) as typeof fs.fstatSync);
    try {
      await expect(saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir)).rejects.toBe(failure);
      expect(fs.readdirSync(dir)).toEqual(["keep.txt"]);
      expect(fs.readFileSync(keep, "utf8")).toBe("unrelated");
    } finally {
      fstat.mockRestore();
    }

    await saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir);
    expect(fs.readFileSync(first)).toEqual(Buffer.from([1]));
    expect(fs.readFileSync(second)).toEqual(Buffer.from([2]));
    expect(fs.readFileSync(keep, "utf8")).toBe("unrelated");
  });

  it.each([
    ["empty replacement", ""],
    ["non-empty replacement", "replacement"],
  ])("preserves a concurrent %s when fstatSync fails after exclusive creation", async (_label, content) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
    tempDirs.push(dir);
    const keep = path.join(dir, "keep.txt");
    const first = path.join(dir, "first.pdf");
    const second = path.join(dir, "second.pdf");
    const moved = path.join(dir, "moved-second.pdf");
    fs.writeFileSync(keep, "unrelated");
    const realFstatSync = fs.fstatSync;
    const failure = Object.assign(new Error("simulated fstat failure"), { code: "EIO" });
    let callCount = 0;
    const fstat = vi.spyOn(fs, "fstatSync").mockImplementation(((fd, options) => {
      callCount += 1;
      if (callCount === 2) {
        fs.renameSync(second, moved);
        fs.writeFileSync(second, content, { flag: "wx" });
        throw failure;
      }
      return realFstatSync(fd, options);
    }) as typeof fs.fstatSync);
    try {
      await expect(saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir)).rejects.toBe(failure);
    } finally {
      fstat.mockRestore();
    }

    expect(fs.existsSync(first)).toBe(false);
    expect(fs.readFileSync(second, "utf8")).toBe(content);
    expect(fs.readFileSync(moved)).toEqual(Buffer.alloc(0));
    expect(fs.readFileSync(keep, "utf8")).toBe("unrelated");
  });

  it("preserves a concurrent symlink replacement when fstatSync fails after exclusive creation", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
    tempDirs.push(dir);
    const keep = path.join(dir, "keep.txt");
    const first = path.join(dir, "first.pdf");
    const second = path.join(dir, "second.pdf");
    const moved = path.join(dir, "moved-second.pdf");
    fs.writeFileSync(keep, "unrelated");
    const realFstatSync = fs.fstatSync;
    const failure = Object.assign(new Error("simulated fstat failure"), { code: "EIO" });
    let callCount = 0;
    const fstat = vi.spyOn(fs, "fstatSync").mockImplementation(((fd, options) => {
      callCount += 1;
      if (callCount === 2) {
        fs.renameSync(second, moved);
        fs.symlinkSync(keep, second);
        throw failure;
      }
      return realFstatSync(fd, options);
    }) as typeof fs.fstatSync);
    try {
      await expect(saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir)).rejects.toBe(failure);
    } finally {
      fstat.mockRestore();
    }

    expect(fs.existsSync(first)).toBe(false);
    expect(fs.lstatSync(second).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(second)).toBe(keep);
    expect(fs.readFileSync(moved)).toEqual(Buffer.alloc(0));
    expect(fs.readFileSync(keep, "utf8")).toBe("unrelated");
  });

  it("does not blindly unlink an unverified path when both fstatSync and probe verification fail", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
    tempDirs.push(dir);
    const keep = path.join(dir, "keep.txt");
    const first = path.join(dir, "first.pdf");
    const second = path.join(dir, "second.pdf");
    fs.writeFileSync(keep, "unrelated");
    const realFstatSync = fs.fstatSync;
    const realWriteSync = fs.writeSync;
    const failure = Object.assign(new Error("simulated fstat failure"), { code: "EIO" });
    const probeFailure = Object.assign(new Error("simulated probe write failure"), { code: "ENOSPC" });
    let callCount = 0;
    let fstatFailed = false;
    const fstat = vi.spyOn(fs, "fstatSync").mockImplementation(((fd, options) => {
      callCount += 1;
      if (callCount === 2) {
        fstatFailed = true;
        throw failure;
      }
      return realFstatSync(fd, options);
    }) as typeof fs.fstatSync);
    const write = vi.spyOn(fs, "writeSync").mockImplementation(((...args: Parameters<typeof fs.writeSync>) => {
      if (fstatFailed) throw probeFailure;
      return realWriteSync(...args);
    }) as typeof fs.writeSync);
    try {
      await expect(saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir)).rejects.toBe(failure);
    } finally {
      write.mockRestore();
      fstat.mockRestore();
    }

    expect(fs.existsSync(first)).toBe(false);
    expect(fs.existsSync(second)).toBe(true);
    expect(fs.readFileSync(keep, "utf8")).toBe("unrelated");
  });

  it("preserves the original write error when unlinkSync is denied during rollback", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-batch-"));
    tempDirs.push(dir);
    const keep = path.join(dir, "keep.txt");
    const first = path.join(dir, "first.pdf");
    const second = path.join(dir, "second.pdf");
    fs.writeFileSync(keep, "unrelated");
    const realWriteFileSync = fs.writeFileSync;
    const realUnlinkSync = fs.unlinkSync;
    const failure = Object.assign(new Error("simulated disk full"), { code: "ENOSPC" });
    const eacces = Object.assign(new Error("permission denied"), { code: "EACCES" });
    const write = vi.spyOn(fs, "writeFileSync")
      .mockImplementationOnce(realWriteFileSync)
      .mockImplementationOnce((fd, bytes) => {
        realWriteFileSync(fd, bytes);
        throw failure;
      });
    const unlink = vi.spyOn(fs, "unlinkSync").mockImplementation((target) => {
      if (String(target) === second) throw eacces;
      return realUnlinkSync(target);
    });
    try {
      await expect(saveOperationResult(makeBatch("first.pdf", "second.pdf"), dir)).rejects.toBe(failure);
    } finally {
      unlink.mockRestore();
      write.mockRestore();
    }

    expect(fs.existsSync(first)).toBe(false);
    expect(fs.existsSync(second)).toBe(true);
    expect(fs.readFileSync(keep, "utf8")).toBe("unrelated");
  });
});


it("accepts direct CLI flags and overrides legacy request output", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gopdf-operation-"));
  tempDirs.push(dir);
  const input = path.join(dir, "input.pdf");
  const output = path.join(dir, "out.pdf");
  const request = path.join(dir, "request.json");
  fs.writeFileSync(input, Uint8Array.of(1));
  fs.writeFileSync(request, JSON.stringify({ args: [{ file: input }, 180, "all"], output: "unused.pdf" }));
  const rotatePdf = vi.fn(async () => Uint8Array.of(7));
  getEngine.mockResolvedValue({ rotatePdf });

  await expect(runEngineOperation("rotate", ["-i", input, "--rotation", "90", "--page-indices", "[0]", "-o", output])).resolves.toBe(0);
  expect(rotatePdf).toHaveBeenLastCalledWith(Uint8Array.of(1), 90, [0]);
  await expect(runEngineOperation("rotate", ["--request", request, "--output", output])).resolves.toBe(0);
  expect(rotatePdf).toHaveBeenLastCalledWith(Uint8Array.of(1), 180, "all");
  expect(fs.readFileSync(output)).toEqual(Buffer.from([7]));
});

it("streams single binary results without a text summary", async () => {
  const write = vi.fn();
  await expect(saveOperationResult(new Blob([Uint8Array.of(4)]), undefined, write)).resolves.toBe("");
  expect(write).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(4));
});
