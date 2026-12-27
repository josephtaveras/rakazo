import { AGENT_IMPORT_ARCHIVE_LIMITS, openAgentImportArchive } from "@rakazo/core/agent-import";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import * as z from "zod";

// Local OOXML parts only. Never evaluate formulas, follow external relationships or render markup.
const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: false,
  isArray: (name) => ["Relationship", "sheet", "row", "c", "si", "r", "hyperlink"].includes(name),
});
const text = z.union([
  z.string(),
  z.object({ "#text": z.string().optional() }).transform((t) => t["#text"] ?? ""),
]);
const label = z
  .object({ t: text.optional(), r: z.array(z.object({ t: text })).optional() })
  .transform((s) => s.t ?? s.r?.map((r) => r.t).join("") ?? "");
const cell = z.object({
  "@_r": z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/),
  "@_t": z.string().optional(),
  v: text.optional(),
  f: text.optional(),
  is: label.optional(),
});
const rows = z.object({
  worksheet: z.object({
    hyperlinks: z
      .object({
        hyperlink: z.array(
          z.object({
            "@_ref": z.string(),
            "@_id": z.string().optional(),
            "@_location": z.string().optional(),
          }),
        ),
      })
      .optional(),
    sheetData: z.union([
      z.literal(""),
      z.object({ row: z.array(z.object({ c: z.array(cell).optional() })).optional() }),
    ]),
  }),
});
const manifest = z.object({
  workbook: z.object({
    sheets: z.object({
      sheet: z
        .array(z.object({ "@_name": z.string(), "@_id": z.string() }))
        .min(1)
        .max(64),
    }),
  }),
});
const relationships = z.object({
  Relationships: z.object({
    Relationship: z.array(
      z.object({
        "@_Id": z.string(),
        "@_Target": z.string(),
        "@_TargetMode": z.string().optional(),
      }),
    ),
  }),
});
const strings = z.object({ sst: z.object({ si: z.array(label).optional() }) });

export function inspectWorkbook(bytes: Uint8Array) {
  if (bytes[0] !== 80 || bytes[1] !== 75) throw new Error("Expected XLSX");
  const archive = openAgentImportArchive(
    bytes,
    {
      ...AGENT_IMPORT_ARCHIVE_LIMITS,
      entries: 2048,
      fileBytes: 2 * 1024 * 1024,
      readBytes: 4 * 1024 * 1024,
    },
    { findHome: false },
  );
  function read(path: string): unknown {
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(archive.readBytes(path));
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true)
      throw new Error("Invalid workbook XML");
    return parser.parse(xml);
  }
  const sheets = manifest.parse(read("xl/workbook.xml")).workbook.sheets.sheet;
  const links = relationships.parse(read("xl/_rels/workbook.xml.rels")).Relationships.Relationship;
  const shared = archive.paths.includes("xl/sharedStrings.xml")
    ? (strings.parse(read("xl/sharedStrings.xml")).sst.si ?? [])
    : [];
  const lines: string[] = [];
  let remaining = 2 * 1024 * 1024;
  function line(record: Record<string, unknown>) {
    const value = JSON.stringify(record);
    remaining -= value.length + 1;
    if (remaining < 0 || lines.length >= 25000) throw new Error("Workbook too large");
    lines.push(value);
  }
  for (const sheet of sheets) {
    const link = links.find((x) => x["@_Id"] === sheet["@_id"]);
    const target = link?.["@_Target"];
    if (
      !target ||
      link?.["@_TargetMode"] === "External" ||
      !/^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(target)
    )
      throw new Error("Unsupported worksheet");
    const sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const { sheetData: data, hyperlinks } = rows.parse(read(sheetPath)).worksheet;
    line({ sheet: sheet["@_name"] });
    if (hyperlinks) {
      const relPath = `${sheetPath.replace("worksheets/", "worksheets/_rels/")}.rels`;
      const targets = new Map(
        archive.paths.includes(relPath)
          ? relationships
              .parse(read(relPath))
              .Relationships.Relationship.map((r) => [r["@_Id"], r["@_Target"]])
          : [],
      );
      for (const link of hyperlinks.hyperlink) {
        const id = link["@_id"];
        const href = id ? targets.get(id) : undefined;
        if (id && !href) throw new Error("Missing hyperlink target");
        line({ cell: link["@_ref"], hyperlink: href, location: link["@_location"] });
      }
    }
    if (!data) continue;
    for (const row of data.row ?? [])
      for (const c of row.c ?? []) {
        const type = c["@_t"];
        let value = c.is ?? c.v;
        if (type === "s") {
          if (!c.v || !/^\d+$/.test(c.v) || shared[Number(c.v)] === undefined)
            throw new Error("Missing shared string");
          value = shared[Number(c.v)];
        }
        if (c.f === "") throw new Error("Unresolved shared formula");
        line({
          cell: c["@_r"],
          type,
          ...(c.f === undefined ? { value } : { formula: c.f, cached: value ?? null }),
        });
      }
  }
  return lines.join("\n");
}
