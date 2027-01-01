export {
  HOME_REVIEW_TIMEOUT_MS,
  tryHomeReviewLock,
  withLocalHomeWriter,
} from "@rakazo/core/node/local-home-lock";

export async function queueHomeWrite<T>(
  pending: Map<string, Promise<void>>,
  key: string,
  work: () => Promise<T>,
) {
  const previous = pending.get(key) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const slot = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => slot);
  pending.set(key, queued);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (pending.get(key) === queued) pending.delete(key);
  }
}
