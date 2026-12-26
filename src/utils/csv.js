export function escapeCsv(value) {
  const string = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(string)) return `"${string.replace(/"/g, '""')}"`;
  return string;
}

export function toCsv(rows) {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  const lines = [headers.map(escapeCsv).join(',')];
  for (const row of rows) {
    lines.push(headers.map((header) => escapeCsv(row[header])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}