import { execFileSync } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

const CONTAINER_ID = /^[0-9a-f]{64}$/;
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const VOLUME_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const REPORT_FIELDS =
  '{{json .SizeRw}}\t{{json .Image}}{{range .Mounts}}{{if eq .Type "volume"}}\t{{json .Name}}{{end}}{{end}}';

function outputLines(value) {
  return value.trim() === "" ? [] : value.trim().split(/\r?\n/);
}

/** Only an explicitly selected Unix socket is used, independently of Docker contexts and config. */
export async function localDockerReader(socket) {
  const address = await realpath(path.resolve(socket));
  if (
    /[%?#]/u.test(address) ||
    [...address].some((character) => character.charCodeAt(0) < 32) ||
    !(await lstat(address)).isSocket()
  )
    throw new Error("Docker endpoint is not a supported Unix socket");
  return (args) =>
    execFileSync("docker", ["--config", "/dev/null", "--host", `unix://${address}`, ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5_000,
      maxBuffer: 2 * 1024 * 1024,
    });
}

function parseContainer(line) {
  const [rawBytes, rawImage, ...rawVolumes] = line.split("\t");
  const image = JSON.parse(rawImage);
  const volumes = rawVolumes.map((name) => JSON.parse(name));
  if (
    typeof image !== "string" ||
    !IMAGE_ID.test(image) ||
    volumes.some((name) => typeof name !== "string" || !name) ||
    !/^(null|-1|0|[1-9][0-9]*)$/.test(rawBytes)
  )
    throw new Error("Unsupported Docker metadata");
  return {
    bytes: rawBytes === "null" || rawBytes === "-1" ? null : BigInt(rawBytes),
    image,
    volumes,
  };
}

function listIds(read, args, validId) {
  try {
    const ids = outputLines(read(args));
    return ids.every((id) => validId.test(id)) ? new Set(ids) : null;
  } catch {
    return null;
  }
}

function inventoryProject(project, ordinal, read) {
  const label = `label=com.docker.compose.project=${project}`;
  const containers = listIds(
    read,
    ["container", "ls", "--all", "--no-trunc", "--quiet", "--filter", label],
    CONTAINER_ID,
  );
  const labeled = listIds(
    read,
    ["image", "ls", "--all", "--no-trunc", "--quiet", "--filter", label],
    IMAGE_ID,
  );
  const labeledVolumes = listIds(read, ["volume", "ls", "--quiet", "--filter", label], VOLUME_NAME);
  const images = new Set();
  const volumes = new Set();
  let bytes = 0n;
  let measured = 0;
  let inspected = 0;
  for (const container of containers ?? []) {
    try {
      const lines = outputLines(
        read(["container", "inspect", "--size", "--format", REPORT_FIELDS, container]),
      );
      if (lines.length !== 1) continue;
      const result = parseContainer(lines[0]);
      inspected += 1;
      images.add(result.image);
      for (const volume of result.volumes) volumes.add(volume);
      if (result.bytes !== null) {
        bytes += result.bytes;
        measured += 1;
      }
    } catch {
      // A container can disappear after listing. Never include stderr or its identifiers.
    }
  }
  const knownEmpty = containers?.size === 0;
  const coverage =
    containers !== null &&
    containers.size === measured &&
    labeled !== null &&
    labeledVolumes !== null
      ? "measured"
      : "partial";
  return {
    project: ordinal,
    coverage,
    containers: containers?.size ?? null,
    inspectedContainers: containers ? inspected : null,
    measuredWritableLayers: containers ? measured : null,
    observedWritableLayerBytes: knownEmpty || measured ? bytes.toString() : null,
    observedImagesUsedByContainers: knownEmpty || inspected ? images.size : null,
    observedVolumesUsedByContainers: knownEmpty || inspected ? volumes.size : null,
    imagesWithProjectLabel: labeled?.size ?? null,
    volumesWithProjectLabel: labeledVolumes?.size ?? null,
    volumeBytes: null,
  };
}

export async function inventoryDocker(socket, projects, connect = localDockerReader) {
  let read;
  try {
    read = await connect(socket);
  } catch {
    return { coverage: "unavailable", projects: [] };
  }
  const reports = projects.map((project, index) => inventoryProject(project, index + 1, read));
  return {
    coverage: reports.every(({ coverage }) => coverage === "measured") ? "measured" : "partial",
    projects: reports,
    sharedOrUnattributed: {
      imageLayerBytes: null,
      volumeBytes: null,
      buildCacheBytes: null,
    },
  };
}
