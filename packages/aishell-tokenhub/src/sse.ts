/**
 * SSE byte-stream parser for OpenAI-compatible chat-completions.
 *
 * Yields each event's `data` payload; the literal `[DONE]` is yielded as the
 * final value so the caller owns final flushing. EOF before `[DONE]` raises
 * `LlmError('STREAM_CLOSED')`.
 *
 * @module @huaweidevtools/aishell-dsh-tokenhub/sse
 */

import { EventSourceParserStream } from 'eventsource-parser/stream'
import { LlmError } from '@deepseek-ai/dsh-llm'

export const DONE = '[DONE]'

export async function* parseSse(
  stream: ReadableStream<BufferSource>,
): AsyncGenerator<string> {
  const events = stream
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream())
  for await (const { data } of events) {
    yield data
    if (data === DONE) return
  }
  throw new LlmError('SSE stream ended without [DONE]', 'STREAM_CLOSED')
}
