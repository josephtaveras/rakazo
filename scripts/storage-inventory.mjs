import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { inventoryDocker } from "./storage-inventory-docker.mjs";
import { inventoryFiles } from "./storage-inventory-files.mjs";

const categories = ["runtime", "development", "backup", "shared"];
const help = `Usage: node scripts/storage-inventory.mjs [--runtime DIR] [--development DIR]
       [--backup DIR] [--shared DIR] [--docker-socket PATH --docker-project NAME]

Repeat directory and project flags to select more than one. Docker is opt-in.
Only selected roots are inspected. The JSON report uses selection numbers in place of names.
Exit status 2 means some selected data could not be measured.`;

function parseSelection(args) {
  const { values, tokens } = parseArgs({
    args,
    options: {
      runtime: { type: "string", multiple: true },
      development: { type: "string", multiple: true },
      backup: { type: "string", multiple: true },
      shared: { type: "string", multiple: true },
      "docker-socket": { type: "string" },
      "docker-project": { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
    tokens: true,
  });
  if (values.help) return { help: true };
  const roots = [];
  const projects = new Set();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (categories.includes(token.name)) {
      if (!token.value || token.value.includes("\0")) throw new Error("Invalid root");
      roots.push({ category: token.name, directory: path.resolve(token.value) });
    }
    if (token.name === "docker-project") {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(token.value)) throw new Error("Invalid project");
      projects.add(token.value);
    }
  }
  const socket = values["docker-socket"];
  const socketFlags = tokens.filter(
    (token) => token.kind === "option" && token.name === "docker-socket",
  );
  if (
    socketFlags.length > 1 ||
    (socketFlags.length && (!socket || !path.isAbsolute(socket) || socket.includes("\0"))) ||
    Boolean(socket) !== projects.size > 0 ||
    (roots.length === 0 && projects.size === 0)
  )
    throw new Error("Incomplete selection");
  return { roots, socket, projects: [...projects] };
}

export async function storageInventory(args, { connectDocker } = {}) {
  let selection;
  try {
    selection = parseSelection(args);
  } catch {
    return { code: 1, error: "Invalid inventory selection. Use --help for accepted options." };
  }
  if (selection.help) return { code: 0, help };
  const { roots, socket, projects } = selection;
  const files = roots.length ? await inventoryFiles(roots) : null;
  const docker = socket ? await inventoryDocker(socket, projects, connectDocker) : null;
  const partial = [files, docker].some((section) => section && section.coverage !== "measured");
  return { code: partial ? 2 : 0, report: { files, docker } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = await storageInventory(process.argv.slice(2));
    process.exitCode = result.code;
    if (result.report) process.stdout.write(`${JSON.stringify(result.report, null, 2)}\n`);
    else if (result.help) process.stdout.write(`${result.help}\n`);
    else process.stderr.write(`${result.error}\n`);
  } catch {
    process.exitCode = 2;
    process.stderr.write("Inventory did not complete. No totals are available.\n");
  }
}
