export function mailPart(mime: string, type: 'plain' | 'html') {
  const part = mime.split(/^--[^\r\n]+\r?$/m).find((p) => p.includes('Content-Type: text/' + type));
  if (!part) throw Error('Missing ' + type + ' part');
  const [header, ...rest] = part.split(/\r?\n\r?\n/);
  const data = rest.join('\n\n').trim();
  return (
    /encoding: base64/i.test(header!) ? Buffer.from(data, 'base64').toString() : data
  ).replaceAll('\r', '');
}
