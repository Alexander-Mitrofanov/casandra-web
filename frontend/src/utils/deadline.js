// Include response-body reads in the deadline. The race also releases the UI
// if a transport ignores abort. Never retry a write here.
export async function withDeadline(operation, timeout, message, signal) {
  const request = new AbortController();
  if (signal?.aborted) throw new DOMException("Request stopped", "AbortError");
  let timer;
  let stop;
  const ended = new Promise((_, reject) => {
    stop = () => {
      reject(new DOMException("Request stopped", "AbortError"));
      request.abort();
    };
    signal?.addEventListener("abort", stop, { once: true });
    timer = window.setTimeout(() => {
      reject(new Error(message));
      request.abort();
    }, timeout);
  });
  try {
    return await Promise.race([operation(request.signal), ended]);
  } finally {
    signal?.removeEventListener("abort", stop);
    window.clearTimeout(timer);
  }
}
