// PTY表示の純粋な縮約。入力・native操作・完了判定はcoreが所有する。
// 出力削減（RTK の CAP 思想を移植）
const MAX_LINES_BEFORE_ELIDE = 60;
const HEAD_LINES = 30;
const TAIL_LINES = 20;
const MAX_LINE_CHARS_BEFORE_ELIDE = 2000;
const LINE_HEAD_CHARS = 1200;
const LINE_TAIL_CHARS = 600;
const DEDUP_MIN_RUN = 3; // 同一行がこれ以上連続したら 1 行＋件数に畳む

// CSI/OSC/ESC エスケープ・制御文字
// CSI / OSC(BEL or ST 終端) / 残る2文字エスケープ。DCS・PM・APC・SOS(ESC P/^/_/X … BEL or ST 終端、ペイロード本文ごと除去=B10)は
// 遅延量指定の正規表現だと、終端の無い開始ごとに末尾まで読み直して二乗時間になる（SEC-305）ので、dropStringEscapes が線形に取り除く。
export const ANSI_RE =
  /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
// 8-bit C1 controls (U+0080-U+009F, U+009B is CSI and U+009D is OSC) are removed too, as the 7-bit forms are.
export const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g; // \t(09) \n(0a) は残す

/**
 * Removes `ESC P` / `ESC ^` / `ESC _` / `ESC X` strings up to and including their BEL or `ESC \` terminator. A string with no terminator
 * left in the text loses only its two opening characters. Linear: the next terminator is searched for once and reused while it is ahead.
 */
export function dropStringEscapes(text: string): string {
  let at = text.indexOf("\x1b");
  if (at < 0) return text;
  const parts: string[] = [];
  let copied = 0, bel = -2, st = -2; // the next BEL and ESC \ at or after the search start; -1 = none left
  while (at >= 0) {
    const kind = text[at + 1];
    if (kind !== "P" && kind !== "^" && kind !== "_" && kind !== "X") { at = text.indexOf("\x1b", at + 1); continue; }
    const from = at + 2;
    if (bel !== -1 && bel < from) bel = text.indexOf("\x07", from);
    if (st !== -1 && st < from) st = text.indexOf("\x1b\\", from);
    let next = from; // an unterminated string loses its two opening characters only
    if (bel >= 0 && (st < 0 || bel < st)) next = bel + 1;
    else if (st >= 0) next = st + 2;
    parts.push(text.slice(copied, at));
    copied = next;
    at = text.indexOf("\x1b", copied);
  }
  parts.push(text.slice(copied));
  return parts.join("");
}

/** All escape sequences removed, string escapes included. */
export function stripAnsi(text: string): string {
  return dropStringEscapes(text).replace(ANSI_RE, "");
}

export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4.0);
}

/**
 * One step of an incremental wait: joins the bytes kept from the previous step with the new ones, returns the text to search and what to
 * keep. At most `keep` bytes stay, cut after a newline where there is one so a line, an escape sequence or a character is not halved.
 * `cut` says that earlier output is no longer in the text: it then starts with NUL, so that `^` cannot match at the cut.
 */
export function scanWindow(carry: Buffer, chunk: Buffer, keep: number, cut: boolean): { text: string; carry: Buffer; cut: boolean } {
  const joined = carry.length ? Buffer.concat([carry, chunk]) : chunk;
  const text = (cut ? "\u0000" : "") + stripControl(joined.toString("utf8"));
  if (joined.length <= keep) return { text, carry: joined, cut };
  let from = joined.length - keep;
  const newline = joined.indexOf(10, from);
  if (newline >= 0 && newline < joined.length - 1) from = newline + 1;
  else while (from < joined.length && (joined[from] & 0xc0) === 0x80) from++;
  return { text, carry: Buffer.from(joined.subarray(from)), cut: true };
}

export function stripControl(text: string): string {
  // OSC/DCS等の本文内のCRを、印字された進捗断片として扱わない。
  text = dropStringEscapes(text).replace(ANSI_RE, sequence => sequence.startsWith("\x1b[") ? sequence : "");
  text = text.replace(/\r\n/g, "\n"); // CRLF 正規化
  const out: string[] = [];
  for (const line of text.split("\n")) {
    let visibleLine = "";
    for (const part of line.split("\r")) {
      const visible = part.replace(ANSI_RE, "").replace(CTRL_RE, "");
      // CRとcursor表示切替だけでは、既に印字した結果や完了印を消さない。
      if (visible !== "" || /\x1b\[[0-2]?K/.test(part)) visibleLine = visible;
    }
    out.push(visibleLine.trimEnd()); // rstrip (a regexp for it rescans a long inner run of spaces once per space)
  }
  return out.join("\n");
}

function collapseBlanks(lines: string[]): string[] {
  const out: string[] = [];
  let blanks = 0;
  for (const ln of lines) {
    if (ln === "") {
      blanks++;
      if (blanks <= 1) out.push(ln);
    } else {
      blanks = 0;
      out.push(ln);
    }
  }
  while (out.length && out[0] === "") out.shift();
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}

function dedupRuns(lines: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  const n = lines.length;
  while (i < n) {
    let j = i;
    while (j < n && lines[j] === lines[i]) j++;
    const run = j - i;
    if (run >= DEDUP_MIN_RUN && lines[i] !== "") out.push(`${lines[i]}  〈×${run}〉`);
    else out.push(...lines.slice(i, j));
    i = j;
  }
  return out;
}

function surrogateSafeEnd(text: string, end: number): number {
  return end > 0 && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])
    ? end + 1
    : end;
}

function surrogateSafeStart(text: string, start: number): number {
  return start > 0 && start < text.length && /[\uD800-\uDBFF]/.test(text[start - 1]) && /[\uDC00-\uDFFF]/.test(text[start])
    ? start - 1
    : start;
}

function elideLongLines(lines: string[]): string[] {
  return lines.map((line) => {
    if (line.length <= MAX_LINE_CHARS_BEFORE_ELIDE) return line;
    const headEnd = surrogateSafeEnd(line, LINE_HEAD_CHARS);
    const tailStart = surrogateSafeStart(line, line.length - LINE_TAIL_CHARS);
    const omitted = tailStart - headEnd;
    return `${line.slice(0, headEnd)}… <${omitted} chars omitted in line; get the full text with raw:true or line_range> …${line.slice(tailStart)}`;
  });
}

/** RTK 4戦略を移植: 制御除去 / 空白正規化 / 連続重複圧縮 / head+tail 折りたたみ。返り値 [body, meta]。 */
export function reduceOutput(raw: string, name: string, elide = true): [string, string] {
  const rawLinesN = (raw.match(/\n/g)?.length ?? 0) + (raw && !raw.endsWith("\n") ? 1 : 0);
  const cleaned = stripControl(raw);
  let lines = collapseBlanks(cleaned.split("\n"));
  lines = dedupRuns(lines);
  let elided = 0;
  if (elide && lines.length > MAX_LINES_BEFORE_ELIDE) {
    elided = lines.length - HEAD_LINES - TAIL_LINES;
    const hint = `… <${elided} lines omitted; full text with full=true, a range with line_range="A:B"> …`;
    lines = [...lines.slice(0, HEAD_LINES), hint, ...lines.slice(lines.length - TAIL_LINES)];
  }
  if (elide) lines = elideLongLines(lines);
  const body = lines.join("\n");
  const meta =
    `[aiterm ${name}: ${lines.length} lines / ~${estimateTokens(body)} tok ` +
    `(raw ${rawLinesN} lines / ~${estimateTokens(raw)} tok)` +
    (elided ? `; ${elided} lines hidden]` : "]");
  return [body, meta];
}

