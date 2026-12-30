import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  ENGINE_OPERATIONS,
  executeEngineOperation,
  saveOperationResult,
  type EngineOperation,
  type OperationRequest,
} from "../lib/engineOperation.ts";

type ValueType = "text" | "number" | "json" | "boolean" | "file";
type Field = [name: string, type: ValueType];
type Argument = Field | { name: string; fields: Field[]; optional?: boolean };

const optionArguments: Partial<Record<EngineOperation, Argument[]>> = {
  split: [["ranges", "json"]],
  rotate: [["rotation", "number"], ["pageIndices", "json"]],
  organize: [["order", "json"]],
  crop: [{ name: "margins", fields: [["top", "number"], ["bottom", "number"], ["left", "number"], ["right", "number"]] }],
  protect: [["password", "text"]],
  unlock: [["password", "text"]],
  watermark: [
    { name: "content", fields: [["text", "text"], ["image", "json"]] },
    { name: "options", fields: [["fontSize", "number"], ["opacity", "number"], ["rotation", "number"], ["color", "text"], ["tile", "boolean"], ["position", "text"]] },
  ],
  sign: [
    ["pngBytes", "file"],
    { name: "placement", fields: [["pageIndex", "number"], ["x", "number"], ["y", "number"], ["width", "number"], ["height", "number"]] },
  ],
  halve: [{ name: "options", fields: [["orientation", "text"], ["splitRatio", "number"]] }],
  "n-up": [{ name: "options", fields: [["layout", "text"], ["sortOrder", "text"], ["margin", "number"], ["outerMargin", "number"]] }],
  "fill-form": [
    ["values", "json"],
    { name: "options", fields: [["flatten", "boolean"]], optional: true },
  ],
  "page-numbers": [{ name: "options", fields: [["position", "text"], ["startNumber", "number"], ["fontSize", "number"], ["prefix", "text"], ["suffix", "text"], ["color", "text"]] }],
  "header-footer": [{ name: "options", fields: [["header", "text"], ["footer", "text"], ["fontSize", "number"], ["color", "text"], ["margin", "number"]] }],
  "native-text-edit": [["edits", "json"]],
  redact: [["regions", "json"], { name: "options", fields: [["scrubMetadata", "boolean"]], optional: true }],
  "pdf-to-excel": [{ name: "options", fields: [["format", "text"], ["sheetMode", "text"]] }],
  "pdf-to-ppt": [{ name: "options", fields: [["pageIndices", "json"], ["slideLayout", "text"], ["template", "text"]] }],
  "pdf-to-epub": [{ name: "options", fields: [["metadata", "json"], ["devicePreset", "text"], ["coverImage", "file"]] }],
  repair: [{ name: "options", fields: [["password", "text"]], optional: true }],
  "repair-batch": [{ name: "options", fields: [["password", "text"]], optional: true }],
  "apply-edits": [["annotations", "json"]],
};

function flagName(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function readJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch (error) {
    if (!fs.existsSync(value)) throw error;
    return JSON.parse(fs.readFileSync(value, "utf8"));
  }
}

function readFlag(name: string, type: ValueType, value: string): unknown {
  switch (type) {
    case "text":
      return value;
    case "file":
      return { file: value };
    case "json":
      return readJson(value);
    case "number":
      if (value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
      throw new Error(`--${flagName(name)} requires a number.`);
    case "boolean":
      if (value === "true" || value === "false") return value === "true";
      throw new Error(`--${flagName(name)} requires true or false.`);
  }
}

function argumentsFromFlags(
  operation: EngineOperation,
  definitions: Argument[],
  values: Record<string, string | boolean | undefined>,
): unknown[] {
  const args = definitions.map((definition) => {
    if (Array.isArray(definition)) {
      const [name, type] = definition;
      const value = values[flagName(name)];
      if (operation === "rotate" && name === "pageIndices" && (value === undefined || value === "all")) return "all";
      if (typeof value === "string") return readFlag(name, type, value);
      throw new Error(`Provide --${flagName(name)}.`);
    }
    const { name, fields, optional } = definition;
    const json = values[flagName(name)];
    const provided = fields.filter(([field]) => values[flagName(field)] !== undefined);
    if (typeof json === "string") {
      if (provided.length) throw new Error(`Use --${flagName(name)} or individual flags.`);
      const object = readJson(json);
      if (!object || typeof object !== "object" || Array.isArray(object)) {
        throw new Error(`--${flagName(name)} requires a JSON object.`);
      }
      return object;
    }
    if (provided.length) {
      return Object.fromEntries(provided.map(([field, type]) => [
        field, readFlag(field, type, values[flagName(field)] as string),
      ]));
    }
    if (!optional) throw new Error(`Provide --${flagName(name)} or individual flags.`);
    return undefined;
  });
  if (operation === "fill-form" && typeof values["fields-for-validation"] === "string") {
    args.push(readJson(values["fields-for-validation"]));
  }
  // Omit trailing optional arguments while preserving gaps before later arguments.
  while (args.length && args.at(-1) === undefined) args.pop();
  return args;
}

function imageMimeType(file: string): string {
  switch (path.extname(file).toLowerCase()) {
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    default:
      throw new Error(`Expected a JPEG or PNG image: ${file}`);
  }
}

function inputArgument(operation: EngineOperation, paths: string[]): unknown {
  switch (operation) {
    case "merge":
      return paths.map((file) => ({ file }));
    case "repair-batch":
      return paths.map((file) => ({ fileName: path.basename(file), bytes: { file } }));
    case "jpg-to-pdf":
      return paths.map((file) => ({ bytes: { file }, mimeType: imageMimeType(file) }));
    default:
      return { file: paths[0] };
  }
}

function usage(operation: EngineOperation, multi: boolean, flags: string[]): string {
  const input = multi ? "<input...> | --inputs <JSON array or file>" : "<input> | --input <path>";
  const options = flags.map((flag) => `--${flag}`).join(", ");
  return [
    `Usage: gopdf ${operation} (${input}) [--output <path>]`,
    `       gopdf ${operation} --request <request.json> [--output <path>]`,
    options && `Engine flags: ${options}`,
  ].filter(Boolean).join("\n");
}

function parseOperationRequest(operation: EngineOperation, argv: string[]): OperationRequest | undefined {
  const multi = operation === "merge" || operation === "jpg-to-pdf" || operation === "repair-batch";
  const definitions = optionArguments[operation] ?? [];
  const flags = definitions.flatMap((definition) => Array.isArray(definition)
    ? [flagName(definition[0])]
    : [flagName(definition.name), ...definition.fields.map(([name]) => flagName(name))]);
  if (operation === "fill-form") flags.push("fields-for-validation");

  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      input: { type: "string", short: "i" },
      output: { type: "string", short: "o" },
      request: { type: "string" },
      help: { type: "boolean", short: "h" },
      ...(multi ? { inputs: { type: "string" } } : {}),
      ...Object.fromEntries(flags.map((flag) => [flag, { type: "string" as const }])),
    },
  });
  if (values.help) {
    console.log(usage(operation, multi, flags));
    return undefined;
  }
  const { input, inputs, output, request } = values;
  const engineValues: Record<string, string | boolean | undefined> = values;
  const hasFlags = flags.some((flag) => engineValues[flag] !== undefined);
  if (request !== undefined) {
    if (input !== undefined || inputs !== undefined || positionals.length || hasFlags) {
      throw new Error("Use --request or direct input and engine flags.");
    }
    const parsed = JSON.parse(fs.readFileSync(request, "utf8")) as OperationRequest | null;
    if (!Array.isArray(parsed?.args)) throw new Error("Request must include an args array.");
    const destination = output ?? parsed.output;
    if (destination !== undefined && (typeof destination !== "string" || !destination)) {
      throw new Error("Output must be a path.");
    }
    if (operation === "repair-batch" && destination === "-") {
      throw new Error("Set --output to a directory for batch repair.");
    }
    return { args: parsed.args, output: destination };
  }

  const sourceCount = Number(input !== undefined) + Number(inputs !== undefined) + Number(positionals.length > 0);
  if (sourceCount !== 1) throw new Error(usage(operation, multi, flags));
  const paths: unknown = typeof inputs === "string" ? readJson(inputs) : input === undefined ? positionals : [input];
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every((file) => typeof file === "string" && file.length > 0)) {
    throw new Error("Provide one or more input paths.");
  }
  if (!multi && paths.length !== 1) throw new Error("This operation takes one input path.");
  if (operation === "repair-batch" && (!output || output === "-")) throw new Error("Set --output to a directory for batch repair.");
  return { args: [inputArgument(operation, paths), ...argumentsFromFlags(operation, definitions, engineValues)], output };
}

function writeStdout(bytes: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(bytes, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

export async function runEngineOperation(operation: EngineOperation, argv: string[], useTui = false): Promise<number> {
  try {
    const request = parseOperationRequest(operation, argv);
    if (!request) return 0;
    const useStdout = !request.output || request.output === "-";
    const run = async () => {
      const result = await executeEngineOperation(operation, request);
      const summary = await saveOperationResult(
        result,
        useStdout ? undefined : request.output,
        useStdout ? writeStdout : undefined,
      );
      if (summary) console.log(summary);
    };
    if (useTui) {
      const { withSpinner } = await import("../tui/withSpinner.tsx");
      await withSpinner(operation, run);
    } else {
      await run();
    }
    return 0;
  } catch (error) {
    console.error(`[ERROR] ${operation}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

export const ENGINE_OPERATION_NAMES = Object.keys(ENGINE_OPERATIONS) as EngineOperation[];
