import { mkdir, mkdtempDisposable, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { checkDockerHomeAttachment } from "./docker-home-attachments.js";

const id = "a".repeat(64);
const bind = (source: string) => `${id}\t"bind"\t${JSON.stringify(source)}`;
const signal = new AbortController().signal;

async function fixture(root: string) {
  const home = path.join(await realpath(root), "home");
  const sibling = `${home}-other`;
  const subdirectory = path.join(home, "subdir");
  const alias = path.join(sibling, "alias");
  await mkdir(sibling);
  await mkdir(subdirectory, { recursive: true });
  await symlink(subdirectory, alias, "dir");
  return { home, sibling, subdirectory, alias };
}

it.skipIf(process.platform === "win32")(
  "rejects stopped-container mounts on the home, its ancestors and aliases",
  async () => {
    await using temp = await mkdtempDisposable(path.join(tmpdir(), "rakazo-docker-mount-"));
    const { home, sibling, subdirectory, alias } = await fixture(temp.path);
    for (const [source, expected] of [
      [home, "attached"],
      [path.dirname(home), "attached"],
      [subdirectory, "attached"],
      [alias, "attached"],
      [sibling, "no_matching_mount"],
    ]) {
      const actual = await checkDockerHomeAttachment(home, signal, async (args) => {
        if (args[1] === "ls") {
          expect(args).toContain("--all");
          return id;
        }
        return bind(source!);
      });
      expect(actual).toBe(expected);
    }
  },
);

it("withholds evidence after an inconsistent or unresolved engine inspection", async () => {
  await using temp = await mkdtempDisposable(path.join(tmpdir(), "rakazo-docker-mount-"));
  const home = await realpath(temp.path);
  let lists = 0;
  expect(
    await checkDockerHomeAttachment(home, signal, async (args) =>
      args[1] === "ls" ? (++lists === 1 ? id : "") : `${id}\t"tmpfs"`,
    ),
  ).toBe("unconfirmed");
  for (const inspected of ["", `${id}\t"volume"`, `${id}\t"bind"`, "invalid"]) {
    expect(
      await checkDockerHomeAttachment(home, signal, async (args) =>
        args[1] === "ls" ? id : inspected,
      ),
    ).toBe("unconfirmed");
  }
  expect(await checkDockerHomeAttachment(home, signal, async () => "")).toBe("no_matching_mount");
});
