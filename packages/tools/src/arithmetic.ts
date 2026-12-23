const TOKEN = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)|(?:Math\.)?([a-z_][a-z0-9_]*)|(\*\*|[-+*/%(),]))/iy;
const MAX_LENGTH = 500;

type Token = number | { name: string } | string;

function tokenize(expression: string): Token[] {
  const text = expression.trim();
  if (text.length > MAX_LENGTH) throw new Error(`Expression is longer than ${MAX_LENGTH} characters.`);
  const tokens: Token[] = [];
  let at = 0;
  while (at < text.length) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(text);
    if (!m) throw new Error(`Unexpected "${text.slice(at).trim()[0]}" in expression.`);
    at = TOKEN.lastIndex;
    tokens.push(m[1] !== undefined ? Number(m[1]) : m[2] !== undefined ? { name: m[2] } : m[3]!);
  }
  return tokens;
}

/**
 * Work out an arithmetic expression by parsing it. The text comes from a
 * language model, so it must never be run as code (`eval`, `Function`).
 * Only numbers, + - * / % **, parentheses and members of `Math` exist here.
 */
export function evaluateArithmetic(expression: string): number {
  const tokens = tokenize(expression);
  let pos = 0;

  const take = (...symbols: string[]): string | undefined => {
    const t = tokens[pos];
    if (typeof t !== 'string' || !symbols.includes(t)) return undefined;
    pos++;
    return t;
  };
  const expect = (symbol: string) => {
    if (!take(symbol)) throw new Error(`Expected "${symbol}" in expression.`);
  };

  function sum(): number {
    let left = product();
    for (let op = take('+', '-'); op; op = take('+', '-')) {
      const right = product();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function product(): number {
    let left = signed();
    for (let op = take('*', '/', '%'); op; op = take('*', '/', '%')) {
      const right = signed();
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  }

  function signed(): number {
    const op = take('+', '-');
    if (op) return op === '-' ? -signed() : signed();
    const base = value();
    return take('**') ? base ** signed() : base;
  }

  function value(): number {
    if (take('(')) {
      const inner = sum();
      expect(')');
      return inner;
    }
    const t = tokens[pos++];
    if (typeof t === 'number') return t;
    if (typeof t !== 'object') throw new Error(`Unexpected ${t ? `"${t}"` : 'end'} in expression.`);

    // Own members only, so inherited ones such as `constructor` stay out of reach.
    const member: unknown = Object.hasOwn(Math, t.name) ? Math[t.name as keyof Math] : undefined;
    if (typeof member === 'number') return member;
    if (typeof member !== 'function') throw new Error(`Unknown name "${t.name}" in expression.`);
    expect('(');
    const args: number[] = [];
    if (!take(')')) {
      do args.push(sum());
      while (take(','));
      expect(')');
    }
    return member(...args);
  }

  const result = sum();
  if (pos < tokens.length) throw new Error('Expression has something left over at the end.');
  if (!Number.isFinite(result)) throw new Error('Expression did not evaluate to a finite number.');
  return result;
}
