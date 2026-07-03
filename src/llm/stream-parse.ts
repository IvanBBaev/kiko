import type Anthropic from '@anthropic-ai/sdk';

/**
 * Run a structured-output Messages request over the streaming transport and
 * return the fully assembled parsed message (same envelope as
 * `client.messages.parse`: `parsed_output`, `stop_reason`, `usage`).
 *
 * Two reasons this wrapper exists instead of calling `messages.parse` directly:
 *
 * 1. Streaming (finding L5). Synthesis runs adaptive thinking with a high
 *    `max_tokens`, which can take minutes. A non-streaming `messages.parse`
 *    holds a single HTTP response open for the whole generation and hits the
 *    600s request timeout — at which point the billed response is discarded and
 *    the whole run fails. Streaming keeps the connection alive incrementally, so
 *    a long-but-progressing generation is not killed. `.finalMessage()` still
 *    returns the same parsed envelope, so callers read `parsed_output` /
 *    `stop_reason` / `usage` exactly as before.
 *
 * 2. Refusal retry (finding L6). A safety classifier can decline a request
 *    (HTTP 200, `stop_reason: 'refusal'`). A pre-output refusal is not billed
 *    and is often a transient false positive on benign adjacent work, so we
 *    retry once before surfacing it. If the retry also refuses we return the
 *    refusal message and let the caller throw its own domain-specific error
 *    (synthesis vs. LinkedIn wording).
 *
 * The generic parameter preserves the SDK's parsed-output typing: the returned
 * message's `parsed_output` is typed from the params' `output_config.format`
 * schema (the return type is inferred from the SDK's own `.finalMessage()`),
 * just like `messages.parse`.
 */
export async function streamParseWithRefusalRetry<Params extends Anthropic.MessageStreamParams>(
  client: Anthropic,
  params: Params,
) {
  const first = await client.messages.stream(params).finalMessage();
  if (first.stop_reason !== 'refusal') {
    return first;
  }
  // Retry once — a pre-output refusal is unbilled and frequently a transient
  // false positive; a second identical call often succeeds.
  return client.messages.stream(params).finalMessage();
}
