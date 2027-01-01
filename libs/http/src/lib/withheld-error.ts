/** A word safe to log as it is: an error's type or code, never a sentence. */
const WORD = /^[\w.$-]{1,64}$/;

/** One whole stack frame: `    at name (file:1:2)` or `    at file:1:2`. */
const FRAME = /^ {4}at .+:\d+:\d+\)?$/;

/** What may be said of an error whose words may quote something private. */
export interface ErrorKind {
  type: string;
  code?: string;
}

/** An error's type and code, in a fixed form: never its message or its cause's. */
export function errorKind(err: unknown): ErrorKind {
  if (!(err instanceof Error)) return { type: 'Error' };
  const { code } = err as { code?: unknown };
  const word =
    typeof code === 'string' || typeof code === 'number' ? String(code) : '';
  const kind: ErrorKind = { type: WORD.test(err.name) ? err.name : 'Error' };
  // The thrown error's own code (a database's, Node's), for the log: not one of our APIs' codes.
  if (WORD.test(word)) kind.code = word;
  return kind;
}

/** {@link errorKind} as text: `DatabaseQueryError`, or `SomeError (its_code)`. */
export function errorKindText(err: unknown): string {
  const { type, code } = errorKind(err);
  return code ? `${type} (${code})` : type;
}

/**
 * `err` as it may be logged where nothing sent may be: its type, its code and where it was thrown.
 * A database error can quote the value it refused.
 */
export function withheldError(err: unknown): Error {
  const safe = new Error('message withheld');
  safe.name = errorKind(err).type;
  safe.stack = [
    `${errorKindText(err)}: message withheld${queryOf(err)}`,
    ...framesOf(err),
  ].join('\n');
  return safe;
}

/** A query's name as libs/database makes it: a function, or a statement and its table. */
const QUERY = /^(fn::[\w:]{1,64}|[A-Z]{1,8}( \w{1,64})?|query)$/;

/**
 * Which of our queries failed and at which statement, when the error says (a `DatabaseQueryError`).
 * Both come from our own SurrealQL, never from a value sent.
 */
function queryOf(err: unknown): string {
  const { query, statement } = err as { query?: unknown; statement?: unknown };
  const parts = [
    ...(typeof query === 'string' && QUERY.test(query) ? [query] : []),
    ...(Number.isInteger(statement) && (statement as number) >= 0
      ? [`statement ${statement as number}`]
      : []),
  ];
  return parts.length ? ` (${parts.join(', ')})` : '';
}

/**
 * The stack's frames. They start after the message, which may hold lines that look like frames;
 * a stack without its error's message in it can't be told apart, so none of it is kept.
 */
function framesOf(err: unknown): string[] {
  if (!(err instanceof Error) || typeof err.stack !== 'string') return [];
  const at = err.stack.indexOf(err.message);
  if (at === -1) return [];
  return err.stack
    .slice(at + err.message.length)
    .split('\n')
    .filter((line) => FRAME.test(line));
}
