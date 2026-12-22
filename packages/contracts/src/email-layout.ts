// Only fixed markup is emitted. User edits are always rendered as plain text.
export function emailHtml(body: string, subject?: string) {
  const escape = (s: string) =>
    s
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  const blocks = body
    .replace(/\r\n?/g, '\n')
    .split(/\n\n/)
    .map((block) => {
      const [first = '', ...lines] = block.split('\n');
      const match = /^(\d+\.) \[([^\]]+)\] (.+)$/.exec(first);
      if (!match)
        return (
          '<div style="margin:0 0 16px;white-space:pre-wrap">' +
          escape(block).replaceAll('\n', '<br>') +
          '</div>'
        );
      const details = lines
        .map((line) => {
          const field = /^\s*(Campaign brief|Requested change|Please confirm): (.*)$/.exec(line);
          if (!field) return '<div style="white-space:pre-wrap">' + escape(line) + '</div>';
          const color = field[1] === 'Campaign brief' ? '#526071' : '#084f9e';
          return (
            '<div style="margin-top:6px"><strong style="color:' +
            color +
            '">' +
            escape(field[1]!) +
            ':</strong> ' +
            escape(field[2]!) +
            '</div>'
          );
        })
        .join('');
      return (
        '<div style="margin:0 0 16px;padding:12px 16px;border-left:3px solid #246ac2;background:#f5f8fc;border-radius:4px"><div style="color:#405979;font-size:13px;margin-bottom:4px">' +
        escape(match[2]!) +
        '</div><strong style="font-size:16px">' +
        escape(match[1]!) +
        ' ' +
        escape(match[3]!) +
        '</strong>' +
        details +
        '</div>'
      );
    });
  return (
    '<div style="max-width:640px;font:15px/1.6 Arial,sans-serif;color:#1d2939;overflow-wrap:anywhere">' +
    (subject
      ? '<div style="font-size:18px;font-weight:bold;margin-bottom:18px">' +
        escape(subject) +
        '</div>'
      : '') +
    blocks.join('') +
    '</div>'
  );
}
