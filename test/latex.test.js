import test from 'node:test';
import assert from 'node:assert/strict';
import {
  latexToDocument,
  mathToText,
  parseTabular,
  parseBibliography,
  toPlainText,
} from '../src/ingest/latex.js';

const DOC = String.raw`
\documentclass[11pt]{article}
\usepackage{amsmath}
\title{Screen Time and Grades}
\author{A. Author}
\date{\today}
\begin{document}
\maketitle

\begin{abstract}
We surveyed 120 students. % this comment must disappear
\end{abstract}

\section{Introduction}
Prior work is mixed~\cite{smith2019}.

\section{Methods}
We measured daily use. The result was $p < .05$ and $t(28) = 1.05$.
We also report $\chi^2(1) = 5.2$ and $\eta^2 = .21$.

\begin{table}
\caption{Descriptive statistics}
\begin{tabular}{lcc}
\hline
Group & n & Mean \\
\hline
High & 40 & 2.37 \\
Low & 38 & 3.10 \\
\hline
\end{tabular}
\end{table}

\begin{equation}
M = 2.37, \quad SD = 1.04
\end{equation}

We observed a 95\% confidence interval.

\begin{thebibliography}{9}
\bibitem{smith2019} Smith, J. (2019). Screen time and outcomes. Journal of Things, 3(2), 10-20. doi:10.1000/xyz123
\bibitem{doe2021} Doe, A. (2021). A follow-up study. Retrieved from https://example.org/paper
\end{thebibliography}
\end{document}
`;

test('extracts the document title', () => {
  assert.equal(latexToDocument(DOC).title, 'Screen Time and Grades');
});

test('keeps formatting commands inside a title as plain text', () => {
  assert.equal(latexToDocument(String.raw`\title{\textbf{Bold} Title}`).title, 'Bold Title');
});

test('finds all sections in order', () => {
  const { sections } = latexToDocument(DOC);
  const titles = sections.map(s => s.title);
  assert.deepEqual(titles, ['Abstract', 'Introduction', 'Methods', 'References']);
});

test('section offsets bracket their own content', () => {
  const { text, sections } = latexToDocument(DOC);
  const methods = sections.find(s => s.title === 'Methods');
  const slice = text.slice(methods.start, methods.end);
  assert.match(slice, /## Methods/);
  assert.match(slice, /daily use/);
  assert.doesNotMatch(slice, /Surveyed|smith2019|Smith, J\./i);
});

test('strips comments', () => {
  const { text } = latexToDocument(DOC);
  assert.doesNotMatch(text, /this comment must disappear/);
});

test('flattens inline math into readable statistics', () => {
  const { text } = latexToDocument(DOC);
  assert.match(text, /p < \.05/);
  assert.match(text, /t\(28\) = 1\.05/);
  assert.match(text, /chi\^2\(1\) = 5\.2/);
  assert.match(text, /eta\^2 = \.21/);
});

test('flattens display math and equation environments', () => {
  const { text } = latexToDocument(DOC);
  assert.match(text, /M = 2\.37/);
  assert.match(text, /SD = 1\.04/);
});

test('mathToText handles fractions, roots and greek symbols', () => {
  assert.equal(mathToText(String.raw`\frac{a}{b}`), 'a/b');
  assert.equal(mathToText(String.raw`\sqrt{x}`), 'sqrt(x)');
  assert.equal(mathToText(String.raw`\alpha \le \beta`), 'alpha < beta');
  assert.equal(mathToText(String.raw`a \times b`), 'a x b');
});

test('preserves escaped percent signs', () => {
  const { text } = latexToDocument(DOC);
  assert.match(text, /95% confidence interval/);
});

test('records citations as bracketed keys', () => {
  const { text } = latexToDocument(DOC);
  assert.match(text, /\[smith2019\]/);
});

test('drops preamble declarations', () => {
  const { text } = latexToDocument(DOC);
  assert.doesNotMatch(text, /documentclass|usepackage|amsmath/);
});

test('parses a tabular environment into a grid', () => {
  const { tables } = latexToDocument(DOC);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].rows[0], ['Group', 'n', 'Mean']);
  assert.deepEqual(tables[0].rows[1], ['High', '40', '2.37']);
  assert.deepEqual(tables[0].rows[2], ['Low', '38', '3.10']);
});

test('renders table cells into the text so spans can quote them', () => {
  const { text } = latexToDocument(DOC);
  assert.match(text, /High \| 40 \| 2\.37/);
});

test('parseTabular handles multicolumn and rules', () => {
  const grid = parseTabular(String.raw`{lc}
\toprule
\multicolumn{2}{c}{Header} \\
\midrule
A & 1 \\
B & 2 \\
\bottomrule`);
  assert.deepEqual(grid.rows[0], ['Header']);
  assert.deepEqual(grid.rows[1], ['A', '1']);
});

test('parses bibliography entries with doi and year', () => {
  const { references } = latexToDocument(DOC);
  assert.equal(references.length, 2);
  assert.equal(references[0].key, 'smith2019');
  assert.equal(references[0].doi, '10.1000/xyz123');
  assert.equal(references[0].year, 2019);
  assert.match(references[0].raw, /Journal of Things/);
});

test('parseBibliography works on a bare .bbl body', () => {
  const refs = parseBibliography(String.raw`\bibitem{a} Alpha (2018). doi:10.5555/one
\bibitem{b} Beta (2022). No doi here`);
  assert.equal(refs.length, 2);
  assert.equal(refs[0].year, 2018);
  assert.equal(refs[0].doi, '10.5555/one');
  assert.equal(refs[1].doi, undefined);
});

test('unknown commands keep their arguments and lose their name', () => {
  assert.equal(toPlainText(String.raw`\weirdmacro{kept content}`), 'kept content');
  assert.equal(toPlainText(String.raw`\phantom{dropped}`), '');
});

test('turns non-breaking spaces into regular spaces', () => {
  assert.equal(toPlainText('Figure~3 shows this'), 'Figure 3 shows this');
});

test('a quote from the converted text verifies against the converted text', () => {
  const { text } = latexToDocument(DOC);
  assert.ok(text.includes('t(28) = 1.05'));
});

const PREAMBLE_HEAVY = String.raw`\documentclass{article}
\PassOptionsToPackage{numbers, compress}{natbib}
\newcommand\todo[1]{\textcolor{red}{[[#1]]}}
\newcommand{\mc}[1]{\mathcal{#1}}
\def\red#1{\color{red}#1}
\title{Preamble Test}
\begin{document}
Body starts here.
\end{document}
Trailing junk that must not appear.`;

test('discards preamble macro definitions and package options', () => {
  const { text } = latexToDocument(PREAMBLE_HEAVY);
  assert.match(text, /Body starts here/);
  assert.doesNotMatch(text, /natbib/);
  assert.doesNotMatch(text, /numbers, compress/);
  assert.doesNotMatch(text, /mathcal/);
  assert.doesNotMatch(text, /\[\[#1\]\]/);
});

test('discards everything after \\end{document}', () => {
  const { text } = latexToDocument(PREAMBLE_HEAVY);
  assert.doesNotMatch(text, /Trailing junk/);
});

test('still reads the title from the discarded preamble', () => {
  assert.equal(latexToDocument(PREAMBLE_HEAVY).title, 'Preamble Test');
});

test('converts a fragment with no document environment', () => {
  const doc = latexToDocument(String.raw`Some \section{Intro} body text.`);
  assert.match(doc.text, /body text/);
  assert.deepEqual(doc.sections.map(s => s.title), ['Intro']);
});

test('colours drop their arguments without leaking the colour name', () => {
  const doc = latexToDocument(String.raw`\begin{document}
\color{red}
Before \textcolor{blue}{highlighted} after.
\end{document}`);
  assert.match(doc.text, /Before highlighted after\./);
  assert.doesNotMatch(doc.text, /\bred\b|\bblue\b/);
});
