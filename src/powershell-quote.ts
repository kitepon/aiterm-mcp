// The one quoting of a value into a PowerShell single-quoted string. PowerShell ends such a string at U+2018, U+2019, U+201A and U+201B
// as well as at an ASCII apostrophe, so all five are doubled (SEC-302): pasted prose with a curly apostrophe must stay inside the literal.
const SINGLE_QUOTES = /['\u2018\u2019\u201a\u201b]/g;

export function powershellLiteral(value: string): string {
  if (value.includes("\u0000")) throw new Error("POWERSHELL_LITERAL_INVALID: a value for PowerShell cannot contain NUL");
  return `'${value.replace(SINGLE_QUOTES, quote => quote + quote)}'`;
}
