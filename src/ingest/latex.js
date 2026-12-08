/**
 * LaTeX -> plain text.
 *
 * Deliberately a bounded, hand-written scanner rather than a full TeX engine.
 * The subset it needs to handle is well defined: sectioning, inline and display
 * math, tabular environments, bibliography items. Everything else degrades to
 * its brace-group content, which is the right answer for the overwhelming
 * majority of macros.
 *
 * Design notes:
 * - The output text is the canonical string that span offsets refer to, so
 *   nothing here post-processes whitespace (that would invalidate offsets).
 * - Math is flattened to ASCII in a form a statistics regex can read:
 *   `$\chi^2(1) = 5.2$` becomes `chi^2(1) = 5.2`, `\eta^2` becomes `eta^2`.
 * - Unknown commands keep their arguments and drop their name, so `\foo{bar}`
 *   reads as `bar` rather than `foobar`.
 */

const MATH_SYMBOLS = {
  // relations and operators
  le: '<', leq: '<', lt: '<',
  ge: '>', geq: '>', gt: '>',
  ne: '!=', neq: '!=', approx: '~', sim: '~', simeq: '~',
  pm: '+/-', mp: '-/+', times: 'x', cdot: '*', div: '/',
  infty: 'inf', partial: 'd', nabla: 'grad',
  // spacing / punctuation
  ',': '', ';': '', ':': '', '!': '', ' ': ' ', '\\': ' ', '&': ' ',
  '%': '%', '$': '$', '#': '#', '_': '_', '{': '{', '}': '}', '|': '|',
  ldots: '...', dots: '...', cdots: '...', vdots: '...', ddots: '...',
  // greek
  alpha: 'alpha', beta: 'beta', gamma: 'gamma', delta: 'delta',
  epsilon: 'epsilon', varepsilon: 'epsilon', zeta: 'zeta', eta: 'eta',
  theta: 'theta', vartheta: 'theta', iota: 'iota', kappa: 'kappa',
  lambda: 'lambda', mu: 'mu', nu: 'nu', xi: 'xi', omicron: 'omicron',
  pi: 'pi', rho: 'rho', varrho: 'rho', sigma: 'sigma', varsigma: 'sigma',
  tau: 'tau', upsilon: 'upsilon', phi: 'phi', varphi: 'phi', chi: 'chi',
  psi: 'psi', omega: 'omega',
  Gamma: 'Gamma', Delta: 'Delta', Theta: 'Theta', Lambda: 'Lambda',
  Xi: 'Xi', Pi: 'Pi', Sigma: 'Sigma', Upsilon: 'Upsilon', Phi: 'Phi',
  Psi: 'Psi', Omega: 'Omega',
};

/** Commands whose argument is dropped entirely. */
const SKIP_ARGUMENTS = new Set([
  'documentclass', 'usepackage', 'bibliographystyle', 'bibliography',
  'newcommand', 'renewcommand', 'providecommand', 'def', 'gdef', 'edef',
  'label', 'index', 'pagestyle', 'thispagestyle', 'setlength', 'addtolength',
  'vspace', 'hspace', 'includegraphics', 'input', 'include', 'includeonly',
  'cline', 'cmidrule', 'rule', 'phantom', 'hphantom', 'vphantom',
  'nocite', 'bibliography', 'hypersetup',
]);

/** Commands with no arguments that produce nothing. */
const SILENT = new Set([
  'maketitle', 'tableofcontents', 'listoffigures', 'listoftables',
  'newpage', 'clearpage', 'pagebreak', 'linebreak', 'noindent', 'indent',
  'centering', 'raggedright', 'raggedleft', 'small', 'large', 'Large',
  'footnotesize', 'scriptsize', 'tiny', 'huge', 'Huge', 'normalsize',
  'bfseries', 'itshape', 'ttfamily', 'rmfamily', 'sffamily', 'mdseries',
  'hfill', 'vfill', 'par', 'protect', 'relax', 'and', 'hline', 'toprule',
  'midrule', 'bottomrule', 'bigskip', 'medskip', 'smallskip', 'quad', 'qquad',
  'textwidth', 'linewidth', 'columnwidth', 'newline',
]);

const CITE_LIKE = new Set([
  'cite', 'citep', 'citet', 'citealp', 'citeauthor', 'citeyear', 'citeyearpar',
  'parencite', 'textcite', 'autocite', 'supercite', 'nocite',
]);

const REF_LIKE = new Set(['ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref', 'nameref', 'vref']);

const ENV_MATH = new Set([
  'equation', 'equation*', 'align', 'align*', 'eqnarray', 'eqnarray*',
  'gather', 'gather*', 'multline', 'multline*', 'displaymath', 'math',
]);

const ENV_LIST = new Set(['itemize', 'enumerate', 'description', 'compactitem']);

// ---------------------------------------------------------------------------
// low-level scanning helpers
// ---------------------------------------------------------------------------

/** Read a command name starting at `i` (which points at the backslash). */
export function readCommandName(src, i) {
  let j = i + 1;
  if (j >= src.length) return { name: '', next: j };

  if (/[a-zA-Z@]/.test(src[j])) {
    while (j < src.length && /[a-zA-Z@]/.test(src[j])) j++;
    const hadStar = src[j] === '*';
    if (hadStar) j++;
    return { name: src.slice(i + 1, j).replace('*', ''), next: j, starred: hadStar };
  }

  return { name: src[j], next: j + 1, starred: false };
}

/** Read a balanced `{...}` group starting at `i`. Returns inner content. */
export function readGroup(src, i) {
  if (src[i] !== '{') return { content: '', next: i };
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') { j += 2; continue; }
    if (c === '{') { depth++; j++; continue; }
    if (c === '}') {
      depth--;
      j++;
      if (depth === 0) return { content: src.slice(i + 1, j - 1), next: j };
      continue;
    }
    j++;
  }
  return { content: src.slice(i + 1), next: src.length };
}

/** Read a balanced `[...]` optional argument starting at `i`. */
export function readBracket(src, i) {
  if (src[i] !== '[') return { content: '', next: i };
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') { j += 2; continue; }
    if (c === '[') depth++;
    else if (c === ']') {
      depth--;
      if (depth === 0) return { content: src.slice(i + 1, j), next: j + 1 };
    }
    j++;
  }
  return { content: src.slice(i + 1), next: src.length };
}

function skipOptionals(src, i) {
  let j = i;
  while (src[j] === '[') j = readBracket(src, j).next;
  return j;
}

function skipAllGroups(src, i) {
  let j = skipOptionals(src, i);
  while (src[j] === '{') j = readGroup(src, j).next;
  return j;
}

function findUnescaped(src, needle, from) {
  let i = from;
  while (i < src.length) {
    if (src.startsWith(needle, i)) {
      let slashes = 0;
      let k = i - 1;
      while (k >= 0 && src[k] === '\\') { slashes++; k--; }
      if (slashes % 2 === 0) return i;
    }
    i++;
  }
  return -1;
}

function extractEnv(src, from, env) {
  const open = `\\begin{${env}}`;
  const close = `\\end{${env}}`;
  let depth = 1;
  let i = from;
  while (i < src.length) {
    if (src.startsWith(open, i)) { depth++; i += open.length; continue; }
    if (src.startsWith(close, i)) {
      depth--;
      if (depth === 0) return { content: src.slice(from, i), after: i + close.length };
      i += close.length;
      continue;
    }
    i++;
  }
  return { content: src.slice(from), after: src.length };
}

// ---------------------------------------------------------------------------
// math
// ---------------------------------------------------------------------------

/**
 * Flatten a math expression to ASCII text that statistics regexes can read.
 */
export function mathToText(src) {
  let out = '';
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    if (ch === '\\') {
      const { name, next } = readCommandName(src, i);
      i = next;

      const symbol = MATH_SYMBOLS[name];
      if (symbol !== undefined) { out += symbol; continue; }

      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const a = readGroup(src, i);
        const b = readGroup(src, a.next);
        out += `${mathToText(a.content)}/${mathToText(b.content)}`;
        i = b.next;
        continue;
      }

      if (name === 'sqrt') {
        const a = readGroup(src, i);
        out += `sqrt(${mathToText(a.content)})`;
        i = a.next;
        continue;
      }

      if (name === 'text' || name === 'mathrm' || name === 'mathit' || name === 'mathbf'
        || name === 'mathbb' || name === 'mathcal' || name === 'operatorname'
        || name === 'mbox' || name === 'textrm' || name === 'textbf') {
        const a = readGroup(src, i);
        out += mathToText(a.content);
        i = a.next;
        continue;
      }

      // Unknown command: keep arguments, drop the name.
      let j = skipOptionals(src, i);
      let sawGroup = false;
      while (src[j] === '{') {
        const g = readGroup(src, j);
        out += mathToText(g.content);
        j = g.next;
        sawGroup = true;
      }
      i = j;
      if (!sawGroup) { /* spacing-only commands produce nothing */ }
      continue;
    }

    if (ch === '{') {
      const g = readGroup(src, i);
      out += mathToText(g.content);
      i = g.next;
      continue;
    }
    if (ch === '}') { i++; continue; }
    if (ch === '&' || ch === '~') { out += ' '; i++; continue; }
    if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r') { out += ' '; i++; continue; }

    out += ch;
    i++;
  }

  return out.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// tables
// ---------------------------------------------------------------------------

function stripLeadingGroups(content, max) {
  let i = 0;
  for (let n = 0; n < max; n++) {
    let j = i;
    while (j < content.length && /\s/.test(content[j])) j++;
    if (content[j] !== '{') break;
    i = readGroup(content, j).next;
  }
  return content.slice(i);
}

function splitUnescaped(src, separator) {
  const parts = [];
  let depth = 0;
  let current = '';
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    // Row separator `\\` only splits when we are splitting rows.
    if (separator === '\\\\' && ch === '\\' && src[i + 1] === '\\' && depth === 0) {
      parts.push(current);
      current = '';
      i += 2;
      continue;
    }

    if (ch === separator && depth === 0) {
      parts.push(current);
      current = '';
      i++;
      continue;
    }

    if (ch === '{') depth++;
    else if (ch === '}') depth--;

    current += ch;
    i++;
  }

  parts.push(current);
  return parts;
}

const TABLE_NOISE = /\\hline|\\toprule|\\midrule|\\bottomrule|\\cline\{[^}]*\}|\\cmidrule(?:\([^)]*\))?\{[^}]*\}|\\addlinespace/g;

/**
 * Parse a tabular body into a grid of clean cell strings.
 */
export function parseTabular(content) {
  const body = stripLeadingGroups(content, 2).replace(TABLE_NOISE, '');
  const rows = [];

  for (const rawRow of splitUnescaped(body, '\\\\')) {
    if (!rawRow.trim()) continue;
    const cells = splitUnescaped(rawRow, '&').map(cell => toPlainText(cell).replace(/\s+/g, ' ').trim());
    if (cells.every(c => c === '')) continue;
    rows.push(cells);
  }

  return { rows };
}

function renderTable(table) {
  return table.rows.map(row => row.join(' | ')).join('\n');
}

// ---------------------------------------------------------------------------
// bibliography
// ---------------------------------------------------------------------------

const DOI_RE = /\b(10\.\d{4,9}\/[^\s,;}\]]+)/;

/**
 * Parse `\bibitem{key} ...` entries into structured references.
 * Works on a `thebibliography` body and on a raw `.bbl` file.
 */
export function parseBibliography(content) {
  const pattern = /\\bibitem(?:\[[^\]]*\])?\{([^}]*)\}/g;
  const matches = [...content.matchAll(pattern)];
  const references = [];

  for (let k = 0; k < matches.length; k++) {
    const key = matches[k][1].trim();
    const start = matches[k].index + matches[k][0].length;
    const end = k + 1 < matches.length ? matches[k + 1].index : content.length;
    const raw = toPlainText(content.slice(start, end)).replace(/\s+/g, ' ').trim();
    const doi = raw.match(DOI_RE)?.[1];
    const year = raw.match(/\b(19|20)\d{2}\b/)?.[0];

    references.push({
      key,
      raw,
      ...(doi ? { doi } : {}),
      ...(year ? { year: Number(year) } : {}),
    });
  }

  return references;
}

// ---------------------------------------------------------------------------
// document walker
// ---------------------------------------------------------------------------

function slug(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'section';
}

function createContext() {
  return {
    parts: [],
    length: 0,
    title: undefined,
    sections: [],
    references: [],
    tables: [],
    current: null,

    emit(s) {
      if (!s) return;
      this.parts.push(s);
      this.length += s.length;
    },

    lastChar() {
      const last = this.parts[this.parts.length - 1];
      return last ? last[last.length - 1] : '';
    },

    emitMath(rendered) {
      if (!rendered) return;
      if (/[A-Za-z0-9]/.test(this.lastChar()) && /^[A-Za-z0-9]/.test(rendered)) this.emit(' ');
      this.emit(rendered);
    },

    startSection(title) {
      this.closeSection();
      const start = this.length;
      this.emit(`\n\n## ${title}\n\n`);
      this.current = { id: slug(title), title, start, end: null };
      this.sections.push(this.current);
    },

    closeSection() {
      if (this.current && this.current.end === null) this.current.end = this.length;
      this.current = null;
    },

    text() {
      return this.parts.join('');
    },
  };
}

function plainOf(src) {
  const ctx = createContext();
  walk(src, ctx);
  return ctx.text();
}

/** Convert arbitrary LaTeX fragment to clean single-line text. */
export function toPlainText(src) {
  return plainOf(src).replace(/\s+/g, ' ').trim();
}

function handleCommand(name, src, i, ctx) {
  switch (name) {
    case 'section':
    case 'chapter':
    case 'part': {
      const j = skipOptionals(src, i);
      const g = readGroup(src, j);
      const title = toPlainText(g.content);
      if (title) ctx.startSection(title);
      return g.next;
    }

    case 'subsection':
    case 'subsubsection':
    case 'paragraph':
    case 'subparagraph':
    case 'minisec': {
      const j = skipOptionals(src, i);
      const g = readGroup(src, j);
      const title = toPlainText(g.content);
      if (title) ctx.emit(`\n\n${title}\n\n`);
      return g.next;
    }

    case 'title': {
      const g = readGroup(src, skipOptionals(src, i));
      ctx.title = toPlainText(g.content);
      return g.next;
    }

    case 'author':
    case 'date':
    case 'thanks':
    case 'institute':
    case 'affiliation':
    case 'email':
      return skipAllGroups(src, i);

    case 'caption': {
      const g = readGroup(src, skipOptionals(src, i));
      ctx.emit(` ${toPlainText(g.content)} `);
      return g.next;
    }

    case 'begin': {
      const g = readGroup(src, i);
      return handleEnvironment(toPlainText(g.content), src, g.next, ctx);
    }

    case 'end': {
      const g = readGroup(src, i);
      return g.next;
    }

    case 'item':
      ctx.emit('\n- ');
      return i;

    case 'label':
    case 'index':
      return skipAllGroups(src, i);

    case 'multicolumn':
    case 'multirow':
    case 'textcolor':
    case 'colorbox':
    case 'fcolorbox':
    case 'raisebox': {
      let j = skipOptionals(src, i);
      const groups = [];
      while (src[j] === '{') {
        const g = readGroup(src, j);
        groups.push(g.content);
        j = g.next;
      }
      walk(groups[groups.length - 1] ?? '', ctx);
      return j;
    }

    case 'color':
    case 'pagecolor':
    case 'definecolor':
    case 'normalcolor':
      return skipAllGroups(src, i);

    case 'newcommand':
    case 'renewcommand':
    case 'providecommand':
    case 'DeclareMathOperator': {
      let j = skipOptionals(src, i);
      if (src[j] === '\\') j = readCommandName(src, j).next;
      else if (src[j] === '{') j = readGroup(src, j).next;
      return skipAllGroups(src, j);
    }

    case 'def':
    case 'gdef':
    case 'edef':
    case 'xdef': {
      let j = i;
      if (src[j] === '\\') j = readCommandName(src, j).next;
      while (j < src.length && src[j] !== '{') j++;
      return skipAllGroups(src, j);
    }

    case 'footnote': {
      const g = readGroup(src, i);
      ctx.emit(` (${toPlainText(g.content)}) `);
      return g.next;
    }

    case 'href': {
      const url = readGroup(src, i);
      const label = readGroup(src, url.next);
      ctx.emit(toPlainText(label.content));
      return label.next;
    }

    case 'url': {
      const g = readGroup(src, i);
      ctx.emit(toPlainText(g.content));
      return g.next;
    }

    case '\\':
      ctx.emit('\n');
      return i;

    case '%':
    case '&':
    case '_':
    case '$':
    case '#':
    case '{':
    case '}':
      ctx.emit(name);
      return i;

    default:
      break;
  }

  if (CITE_LIKE.has(name)) {
    const g = readGroup(src, skipOptionals(src, i));
    ctx.emit(` [${toPlainText(g.content)}] `);
    return g.next;
  }

  if (REF_LIKE.has(name)) {
    const g = readGroup(src, i);
    ctx.emit(`[${toPlainText(g.content)}]`);
    return g.next;
  }

  if (SKIP_ARGUMENTS.has(name)) return skipAllGroups(src, i);
  if (SILENT.has(name)) return i;

  // Unknown command: keep the content of any brace groups, drop the name.
  let j = skipOptionals(src, i);
  while (src[j] === '{') {
    const g = readGroup(src, j);
    walk(g.content, ctx);
    j = g.next;
  }
  return j;
}

function handleEnvironment(env, src, contentStart, ctx) {
  const base = env.replace(/\*$/, '');
  const { content, after } = extractEnv(src, contentStart, env);

  if (base === 'tabular' || base === 'tabularx' || base === 'longtable' || base === 'array') {
    const table = parseTabular(content);
    ctx.tables.push(table);
    ctx.emit('\n\n');
    ctx.emit(renderTable(table));
    ctx.emit('\n\n');
    return after;
  }

  if (ENV_MATH.has(env) || ENV_MATH.has(base)) {
    ctx.emitMath(mathToText(content));
    return after;
  }

  if (base === 'thebibliography') {
    ctx.references.push(...parseBibliography(content));
    ctx.closeSection();
    const start = ctx.length;
    ctx.emit('\n\n## References\n\n');
    ctx.current = { id: 'references', title: 'References', start, end: null };
    ctx.sections.push(ctx.current);
    for (const ref of ctx.references) ctx.emit(`${ref.raw}\n`);
    return after;
  }

  if (base === 'abstract') {
    ctx.startSection('Abstract');
    walk(content, ctx);
    return after;
  }

  if (base === 'verbatim' || base === 'lstlisting' || base === 'minted') {
    ctx.emit(content);
    return after;
  }

  if (ENV_LIST.has(base)) {
    ctx.emit('\n');
    walk(content, ctx);
    ctx.emit('\n');
    return after;
  }

  walk(content, ctx);
  return after;
}

function walk(src, ctx) {
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    if (ch === '%') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }

    if (ch === '\\') {
      const { name, next } = readCommandName(src, i);

      if (name === '[') {
        const end = findUnescaped(src, '\\]', next);
        const content = end === -1 ? src.slice(next) : src.slice(next, end);
        ctx.emitMath(mathToText(content));
        i = end === -1 ? src.length : end + 2;
        continue;
      }

      if (name === '(') {
        const end = findUnescaped(src, '\\)', next);
        const content = end === -1 ? src.slice(next) : src.slice(next, end);
        ctx.emitMath(mathToText(content));
        i = end === -1 ? src.length : end + 2;
        continue;
      }

      if (name === ')' || name === ']') { i = next; continue; }

      i = handleCommand(name, src, next, ctx);
      continue;
    }

    if (ch === '$') {
      const double = src[i + 1] === '$';
      const delim = double ? '$$' : '$';
      const from = i + delim.length;
      const end = findUnescaped(src, delim, from);
      const content = end === -1 ? src.slice(from) : src.slice(from, end);
      ctx.emitMath(mathToText(content));
      i = end === -1 ? src.length : end + delim.length;
      continue;
    }

    if (ch === '{' || ch === '}') { i++; continue; }
    if (ch === '~') { ctx.emit(' '); i++; continue; }
    if (ch === '&') { ctx.emit(' '); i++; continue; }

    ctx.emit(ch);
    i++;
  }
}

/**
 * Extract `\title{...}` from the preamble. Done before slicing so the title
 * survives even though the preamble itself is discarded.
 */
function extractTitle(source) {
  const at = source.indexOf('\\title');
  if (at === -1) return undefined;

  let j = at + '\\title'.length;
  if (source[j] === '*') j++;
  j = skipOptionals(source, j);
  if (source[j] !== '{') return undefined;

  return toPlainText(readGroup(source, j).content) || undefined;
}

/**
 * Keep only what is between `\begin{document}` and `\end{document}`.
 *
 * Preamble macro definitions are the largest source of noise in real papers
 * (`\newcommand`, `\def`, `\PassOptionsToPackage`). Discarding the preamble is
 * more robust than teaching the scanner every package's declaration syntax.
 */
function sliceBody(source) {
  const open = source.match(/\\begin\s*\{document\}/);
  if (!open) return source;

  const from = open.index + open[0].length;
  const end = source.indexOf('\\end{document}', from);
  return end === -1 ? source.slice(from) : source.slice(from, end);
}

/**
 * Convert a full LaTeX document to a plain-text record.
 *
 * Returns `{ text, sections, references, tables, title }`. Offsets in
 * `sections` are indexes into `text`.
 */
export function latexToDocument(source) {
  const title = extractTitle(source);
  const ctx = createContext();
  ctx.title = title;

  walk(sliceBody(source), ctx);
  ctx.closeSection();

  const text = ctx.text();

  return {
    text,
    // Each section carries its own slice. Redundant against `text`, but it is
    // what the Paper schema stores and it makes section-level checks readable.
    sections: ctx.sections.map(s => {
      const end = s.end ?? text.length;
      return { ...s, end, text: text.slice(s.start, end) };
    }),
    references: ctx.references,
    tables: ctx.tables,
    title,
  };
}
