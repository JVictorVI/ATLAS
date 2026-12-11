export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  // A failed assertion may abort a scenario before its cleanup rejects the operation.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

export async function until(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) { return; }
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error("Expected asynchronous operation did not start");
}
