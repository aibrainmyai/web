/**
 * Reads a server-sent events body and yields each `data:` payload, as sent by the OpenAI streaming API.
 * Comment lines, event names and blank lines are skipped. Multi-line data fields are joined with "\n".
 */
export async function* readSseData(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];

  function* takeLines(final: boolean): Generator<string> {
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      yield* handle(line);
    }
    if (final && buffer) {
      const line = buffer.replace(/\r$/, "");
      buffer = "";
      yield* handle(line);
    }
    if (final && data.length) {
      yield data.join("\n");
      data = [];
    }
  }

  function* handle(line: string): Generator<string> {
    if (line === "") {
      if (data.length) yield data.join("\n");
      data = [];
    } else if (line.startsWith("data:")) {
      data.push(line.slice(5).replace(/^ /, ""));
    }
  }

  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    yield* takeLines(false);
  }
  buffer += decoder.decode();
  yield* takeLines(true);
}
