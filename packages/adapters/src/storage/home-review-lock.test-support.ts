import { once } from "node:events";
import { LocalAgentHomeStore } from "./home.js";

const [root, homeKey, mode] = process.argv.slice(2);
if (!root || !homeKey || (mode !== "hold" && mode !== "publish") || !process.send) {
  throw new Error("Expected an isolated home writer fixture and IPC");
}
const store = new LocalAgentHomeStore(root);
process.send("attempting");
await store.withRevisionWrite(homeKey, async (_revision, writeMarker) => {
  const release = mode === "hold" ? once(process, "message") : undefined;
  process.send?.("holding");
  if (release) await release;
  else await writeMarker();
});
process.disconnect?.();
