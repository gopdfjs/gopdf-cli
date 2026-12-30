# gopdf-cli

Standalone Node monorepo for **`gopdf`** / **`gopdf-cli`** (`@gopdfjs/pdf-cli`).

Engine via published **`@gopdfjs/adapter-node`** + **`@gopdfjs/engine`** — no local Rust/WASM build. **No sibling gopdfjs repo required** for CLI dev/build.

## Runtime layers

```text
gopdf <command> → getEngine() → Gopdf.engineMethod()
                         ↓
     createEngine(adapter)      @gopdfjs/engine
                         ↓ wires plugin-* internally
     createNodeAdapter()        @gopdfjs/adapter-node
                         ↓ loads
                    @gopdfjs/wasm
```

`getEngine()` is the only CLI boot site: it creates `@gopdfjs/adapter-node` and passes it to `createEngine()` from `@gopdfjs/engine`. Every PDF command calls an `engine.*()` method. Plugins are wired inside the engine; commands never import `@gopdfjs/plugin-*`, `@gopdfjs/wasm`, or adapter APIs.

## Commands

| Command | Engine method / purpose |
| --- | --- |
| `compress` | `compressPdf` |
| `grayscale` | `grayscalePdf` |
| `linearize` | `linearizePdf` |
| `pdf-to-jpeg` (`pdf-to-jpg`) | `pdfToJpeg` |
| `pdf-to-text` | `pdfToText` |
| `ocr` | `ocr` |
| `analyze` | `analyzePdf` |
| `compare-text` | `comparePdfText` |
| `merge`, `split`, `rotate`, `organize`, `crop` | Matching `Gopdf` methods |
| `protect`, `unlock`, `watermark`, `sign`, `halve`, `n-up` | Matching `Gopdf` methods |
| `fill-form`, `page-numbers`, `header-footer`, `native-text-edit` | Matching `Gopdf` methods |
| `jpg-to-pdf`, `redact`, `pdf-to-word`, `pdf-to-excel`, `pdf-to-ppt`, `pdf-to-epub` | Matching `Gopdf` methods |
| `repair`, `repair-batch`, `extract-images`, `extract-text-runs`, `apply-edits` | Matching `Gopdf` methods |
| `mcp`, `install` | MCP stdio server and agent configuration |

The commands from `merge` through `apply-edits` accept positional input paths or
`-i` / `--input`. For `merge`, `jpg-to-pdf`, and `repair-batch`, pass multiple
paths or use `--inputs` with a JSON array of paths or a JSON file containing that array.

```sh
gopdf rotate input.pdf --rotation 90 --page-indices all -o rotated.pdf
gopdf rotate -i input.pdf --rotation 180 --page-indices '[0,2]' > rotated.pdf
gopdf merge first.pdf second.pdf -o merged.pdf
gopdf merge --inputs '["first.pdf","second.pdf"]' -o merged.pdf
gopdf fill-form input.pdf --values fields.json --flatten true -o filled.pdf
gopdf crop input.pdf --margins margins.json -o cropped.pdf
```

Use `gopdf <command> --help` for engine flags. Flag names use kebab case
(`pageIndices` becomes `--page-indices`). Arrays and objects accept inline JSON
or a JSON file. Options such as `--margins` accept the whole object or individual
flags such as `--top` and `--bottom`. Pass booleans as `true` or `false`.

Use `-o` / `--output` for a file or omit it to stream a single binary result to
stdout. `--output -` also streams a single result. Split uses an output filename
as a prefix and appends numbered suffixes. Image extraction and direct batch
repair use an output directory. Batch repair requires distinct output basenames
and rejects existing destinations before writing. Use `--plain`, `--no-ui`, or
`GOPDF_PLAIN=1` to disable the interactive spinner. Errors go to stderr and
return a nonzero exit code.

`--request request.json` and MCP still accept arguments in engine method order.
Use `{"file":"input.pdf"}` or `{"base64":"..."}` at byte positions only, including
nested image bytes and EPUB cover images. A form key named `file` or `base64` is
passed to the engine as a form value. CLI `--output` can override the request path.
MCP requires an output path when returning a file.

```json
{"args":[{"file":"input.pdf"},90,"all"],"output":"rotated.pdf"}
```

The matching MCP tools are named `gopdf_<command>` (hyphens become underscores) and accept the same `args` and `output` fields. The existing MCP tools remain available for the original command set.

## Layout

```
gopdf-cli/
  apps/
    cli/                    @gopdfjs/pdf-cli — bin (`gopdf`, `gopdf mcp`, `gopdf install …`)
    site/                   @gopdf-cli/site — docs + MCP guide (GitHub Pages)
  packages/
    setup/                  @gopdf-cli/setup — MCP agent config installer (CLI-only, not @gopdfjs/*)
  fixtures/
    pdf/                    test PDFs
```

There is no vendored `packages/engine`; the CLI runtime uses the published npm packages.

## Dev

```bash
pnpm install
pnpm build
pnpm test
```

```bash
node apps/cli/dist/index.mjs compress fixtures/pdf/py-pdf-libre-writer.pdf
```

## Publish

`@gopdfjs/pdf-cli` on npm. Lib packages here are workspace-private unless published separately.
